import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { z } from "zod";
import {
  AgentApproveRequestSchema,
  AgentPlanRequestSchema,
  TriageReplyRequestSchema,
} from "@relayops/shared";
import { planCampaignWithAgent } from "../agent/campaignAgent";
import {
  AgentConfigError,
  AgentQuotaExceededError,
  type GenerateContentFn,
} from "../agent/gemini";
import { classifyReply } from "../agent/replyClassifier";
import {
  mapAgentRunRow,
  mapCampaignRow,
  type AgentRunRow,
  type CampaignRow,
  type EmailJobRow,
} from "../db/mappers";
import {
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "../queue/emailQueue";
import {
  enqueueCreatedEmailJobs,
  insertCampaignAndJobsTx,
  resolveCampaignSender,
} from "../services/campaigns";
import { extractExplicitUserId, resolveScopedUserId } from "./userScope";

const UuidSchema = z.string().uuid();

export interface AgentRouterDeps {
  pool: Pool;
  redis: Pick<Redis, "get">;
  enqueueEmailJob?: EnqueueEmailJobFn;
  generateContent?: GenerateContentFn;
  fetchFn?: typeof fetch;
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;

  router.post(
    "/agent/plan",
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = AgentPlanRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid agent plan request",
          details: parsed.error.flatten(),
        });
        return;
      }

      try {
        const resolvedUser = await resolveScopedUserId(deps.pool, req);
        if (resolvedUser.status !== 200) {
          res.status(resolvedUser.status).json({ error: resolvedUser.error });
          return;
        }

        const sender = await resolveCampaignSender(
          deps.pool,
          parsed.data.senderId,
          resolvedUser.userId,
        );
        if (!sender) {
          res.status(parsed.data.senderId ? 404 : 400).json({
            error: parsed.data.senderId
              ? "Sender not found"
              : "No sender available",
          });
          return;
        }

        const senderEmailRes = await deps.pool.query<{ email: string }>(
          "SELECT email FROM senders WHERE id = $1 LIMIT 1",
          [sender.id],
        );
        const senderEmail =
          senderEmailRes.rows[0]?.email ?? "sender@relayops.local";

        const { run } = await planCampaignWithAgent(
          {
            pool: deps.pool,
            redis: deps.redis,
            generateContent: deps.generateContent,
            fetchFn: deps.fetchFn,
          },
          {
            userId: resolvedUser.userId,
            senderId: sender.id,
            senderEmail,
            request: parsed.data,
          },
        );

        res.status(201).json({ run });
      } catch (err) {
        if (err instanceof AgentQuotaExceededError) {
          res.status(429).json({
            error: err.message,
            usedTokens: err.usedTokens,
            limitTokens: err.limitTokens,
          });
          return;
        }
        if (err instanceof AgentConfigError) {
          res.status(503).json({ error: err.message });
          return;
        }
        next(err);
      }
    },
  );

  router.get(
    "/agent/runs",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res
            .status(400)
            .json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        const result =
          explicit.kind === "ok"
            ? await deps.pool.query<AgentRunRow>(
                `SELECT *
                 FROM agent_runs
                 WHERE user_id = $1
                 ORDER BY created_at DESC
                 LIMIT 30`,
                [explicit.userId],
              )
            : await deps.pool.query<AgentRunRow>(
                `SELECT *
                 FROM agent_runs
                 ORDER BY created_at DESC
                 LIMIT 30`,
              );

        res.json({ runs: result.rows.map(mapAgentRunRow) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/agent/runs/:id/approve",
    async (req: Request, res: Response, next: NextFunction) => {
      const idCheck = UuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: "Invalid agent run ID" });
        return;
      }

      const parsed = AgentApproveRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid campaign approval payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      const input = parsed.data;
      const startAtMs = Date.parse(input.startAt);
      if (Number.isNaN(startAtMs)) {
        res.status(400).json({ error: "Invalid startAt timestamp" });
        return;
      }

      try {
        const sender = await resolveCampaignSender(deps.pool, input.senderId);
        if (!sender) {
          res.status(input.senderId ? 404 : 400).json({
            error: input.senderId
              ? "Sender not found"
              : "No sender available",
          });
          return;
        }

        const client = await deps.pool.connect();
        let updatedRunRow: AgentRunRow;
        let campaignRow: CampaignRow;
        let jobRows: EmailJobRow[];

        try {
          await client.query("BEGIN");

          const existingRun = await client.query<AgentRunRow>(
            "SELECT * FROM agent_runs WHERE id = $1 FOR UPDATE",
            [idCheck.data],
          );

          const runRow = existingRun.rows[0];
          if (!runRow) {
            await client.query("ROLLBACK");
            res.status(404).json({ error: "Agent run not found" });
            return;
          }

          if (runRow.status !== "pending_approval") {
            await client.query("ROLLBACK");
            res.status(409).json({
              error: `Agent run cannot be approved from status '${runRow.status}'`,
            });
            return;
          }

          const created = await insertCampaignAndJobsTx(
            client,
            sender,
            input,
            startAtMs,
          );
          campaignRow = created.campaignRow;
          jobRows = created.jobRows;

          const approved = await client.query<AgentRunRow>(
            `UPDATE agent_runs
             SET status = 'approved',
                 campaign_id = $2,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [idCheck.data, campaignRow.id],
          );
          updatedRunRow = approved.rows[0];

          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        await enqueueCreatedEmailJobs(jobRows, enqueue);

        res.status(200).json({
          run: mapAgentRunRow(updatedRunRow),
          campaign: mapCampaignRow(campaignRow),
          jobCount: jobRows.length,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/agent/runs/:id/reject",
    async (req: Request, res: Response, next: NextFunction) => {
      const idCheck = UuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: "Invalid agent run ID" });
        return;
      }

      try {
        const updated = await deps.pool.query<AgentRunRow>(
          `UPDATE agent_runs
           SET status = 'rejected',
               updated_at = NOW()
           WHERE id = $1 AND status = 'pending_approval'
           RETURNING *`,
          [idCheck.data],
        );

        if (updated.rows[0]) {
          res.json({ run: mapAgentRunRow(updated.rows[0]) });
          return;
        }

        const existing = await deps.pool.query<{ status: string }>(
          "SELECT status FROM agent_runs WHERE id = $1 LIMIT 1",
          [idCheck.data],
        );
        if (!existing.rows[0]) {
          res.status(404).json({ error: "Agent run not found" });
          return;
        }

        res.status(409).json({
          error: `Agent run cannot be rejected from status '${existing.rows[0].status}'`,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/agent/triage-reply",
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = TriageReplyRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid reply triage payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      try {
        const resolvedUser = await resolveScopedUserId(deps.pool, req);
        if (resolvedUser.status !== 200) {
          res.status(resolvedUser.status).json({ error: resolvedUser.error });
          return;
        }

        const classified = await classifyReply(parsed.data, {
          generateContent: deps.generateContent,
          fetchFn: deps.fetchFn,
        });

        const inserted = await deps.pool.query<AgentRunRow>(
          `INSERT INTO agent_runs (
             user_id,
             run_type,
             prompt,
             model,
             status,
             tool_trace,
             draft_payload,
             input_tokens,
             output_tokens,
             estimated_cost_usd
           )
           VALUES ($1, 'reply_triage', $2, $3, 'completed', '[]'::jsonb, $4::jsonb, $5, $6, $7)
           RETURNING *`,
          [
            resolvedUser.userId,
            parsed.data.replyText,
            classified.model,
            JSON.stringify(classified.result),
            classified.inputTokens,
            classified.outputTokens,
            classified.estimatedCostUsd,
          ],
        );

        res.status(200).json({
          result: classified.result,
          run: mapAgentRunRow(inserted.rows[0]),
        });
      } catch (err) {
        if (err instanceof AgentConfigError) {
          res.status(503).json({ error: err.message });
          return;
        }
        next(err);
      }
    },
  );

  return router;
}
