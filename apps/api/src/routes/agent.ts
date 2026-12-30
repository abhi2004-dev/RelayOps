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
import {
  GUEST_FALLBACK_REASON,
  buildFallbackCampaignPlan,
  buildFallbackReplyTriage,
  consumeGuestAiQuota,
} from "../agent/guestFallbacks";
import { classifyReply } from "../agent/replyClassifier";
import {
  mapAgentRunRow,
  mapCampaignRow,
  type AgentRunRow,
  type CampaignRow,
  type EmailJobRow,
} from "../db/mappers";
import { requireAuth } from "../middleware/auth";
import {
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "../queue/emailQueue";
import {
  enqueueCreatedEmailJobs,
  insertCampaignAndJobsTx,
  resolveCampaignSender,
} from "../services/campaigns";
import { getClientIp } from "../utils/guestToken";

const UuidSchema = z.string().uuid();
const MAX_GUEST_RECIPIENTS = 25;

export interface AgentRouterDeps {
  pool: Pool;
  redis: Pick<Redis, "get" | "eval">;
  enqueueEmailJob?: EnqueueEmailJobFn;
  generateContent?: GenerateContentFn;
  fetchFn?: typeof fetch;
}

export function createAgentRouter(deps: AgentRouterDeps): Router {
  const router = Router();
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;

  router.post(
    "/agent/plan",
    requireAuth,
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
        const auth = req.auth!;
        const isGuest = auth.role === "guest";

        const sender = await resolveCampaignSender(
          deps.pool,
          isGuest ? undefined : parsed.data.senderId,
          auth.userId,
          auth.role,
        );
        if (!sender) {
          res.status(parsed.data.senderId && !isGuest ? 404 : 400).json({
            error:
              parsed.data.senderId && !isGuest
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

        if (isGuest) {
          const quota = await consumeGuestAiQuota(deps.redis, {
            userId: auth.userId,
            ip: getClientIp(req),
            kind: "plan",
          });

          const persistFallbackPlan = async () => {
            const startAtIso = parsed.data.startAt ?? new Date().toISOString();
            const fallback = await buildFallbackCampaignPlan(deps.redis, {
              prompt: parsed.data.prompt,
              leads: parsed.data.leads,
              senderId: sender.id,
              startAtIso,
              maxRecipients: MAX_GUEST_RECIPIENTS,
              windowSeconds: 60,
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
               VALUES ($1, 'prompt_to_campaign', $2, 'demo-fallback:cached-v1', 'pending_approval', $3::jsonb, $4::jsonb, 0, 0, 0)
               RETURNING *`,
              [
                auth.userId,
                parsed.data.prompt,
                JSON.stringify(fallback.toolTrace),
                JSON.stringify(fallback.draft),
              ],
            );
            const run = {
              ...mapAgentRunRow(inserted.rows[0]),
              isFallbackDemo: true,
              fallbackReason: GUEST_FALLBACK_REASON,
            };
            res.status(201).json({
              run,
              isFallbackDemo: true,
              fallbackReason: GUEST_FALLBACK_REASON,
            });
          };

          if (!quota.allowed) {
            await persistFallbackPlan();
            return;
          }

          try {
            const { run } = await planCampaignWithAgent(
              {
                pool: deps.pool,
                redis: deps.redis,
                generateContent: deps.generateContent,
                fetchFn: deps.fetchFn,
              },
              {
                userId: auth.userId,
                senderId: sender.id,
                senderEmail,
                request: parsed.data,
                maxRecipientsOverride: MAX_GUEST_RECIPIENTS,
                windowSeconds: 60,
              },
            );
            res.status(201).json({ run });
            return;
          } catch {
            await persistFallbackPlan();
            return;
          }
        }

        // Developer Mode: full live LLM tool loop with zero guest quota/fallbacks
        const { run } = await planCampaignWithAgent(
          {
            pool: deps.pool,
            redis: deps.redis,
            generateContent: deps.generateContent,
            fetchFn: deps.fetchFn,
          },
          {
            userId: auth.userId,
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
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const result = await deps.pool.query<AgentRunRow>(
          `SELECT *
           FROM agent_runs
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 30`,
          [req.auth!.userId],
        );

        res.json({
          runs: result.rows.map((row) => {
            const mapped = mapAgentRunRow(row);
            if (mapped.model === "demo-fallback:cached-v1") {
              return {
                ...mapped,
                isFallbackDemo: true,
                fallbackReason: GUEST_FALLBACK_REASON,
              };
            }
            return mapped;
          }),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/agent/runs/:id/approve",
    requireAuth,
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
      const auth = req.auth!;
      const isGuest = auth.role === "guest";

      if (isGuest && input.recipients.length > MAX_GUEST_RECIPIENTS) {
        res.status(400).json({
          error: `Guest demo campaigns are capped at ${MAX_GUEST_RECIPIENTS} recipients`,
        });
        return;
      }

      const startAtMs = Date.parse(input.startAt);
      if (Number.isNaN(startAtMs)) {
        res.status(400).json({ error: "Invalid startAt timestamp" });
        return;
      }

      try {
        const sender = await resolveCampaignSender(
          deps.pool,
          isGuest ? undefined : input.senderId,
          auth.userId,
          auth.role,
        );
        if (!sender) {
          res.status(input.senderId && !isGuest ? 404 : 400).json({
            error:
              input.senderId && !isGuest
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
            "SELECT * FROM agent_runs WHERE id = $1 AND user_id = $2 FOR UPDATE",
            [idCheck.data, auth.userId],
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
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      const idCheck = UuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: "Invalid agent run ID" });
        return;
      }

      const userId = req.auth!.userId;

      try {
        const updated = await deps.pool.query<AgentRunRow>(
          `UPDATE agent_runs
           SET status = 'rejected',
               updated_at = NOW()
           WHERE id = $1 AND user_id = $2 AND status = 'pending_approval'
           RETURNING *`,
          [idCheck.data, userId],
        );

        if (updated.rows[0]) {
          res.json({ run: mapAgentRunRow(updated.rows[0]) });
          return;
        }

        const existing = await deps.pool.query<{ status: string }>(
          "SELECT status FROM agent_runs WHERE id = $1 AND user_id = $2 LIMIT 1",
          [idCheck.data, userId],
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
    requireAuth,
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
        const auth = req.auth!;
        const isGuest = auth.role === "guest";

        if (isGuest) {
          const quota = await consumeGuestAiQuota(deps.redis, {
            userId: auth.userId,
            ip: getClientIp(req),
            kind: "triage",
          });

          const persistFallbackTriage = async () => {
            const fallbackResult = buildFallbackReplyTriage(
              parsed.data.replyText,
            );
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
               VALUES ($1, 'reply_triage', $2, 'demo-fallback:cached-v1', 'completed', '[]'::jsonb, $3::jsonb, 0, 0, 0)
               RETURNING *`,
              [
                auth.userId,
                parsed.data.replyText,
                JSON.stringify(fallbackResult),
              ],
            );
            const run = {
              ...mapAgentRunRow(inserted.rows[0]),
              isFallbackDemo: true,
              fallbackReason: GUEST_FALLBACK_REASON,
            };
            res.status(200).json({
              result: fallbackResult,
              run,
              isFallbackDemo: true,
              fallbackReason: GUEST_FALLBACK_REASON,
            });
          };

          if (!quota.allowed) {
            await persistFallbackTriage();
            return;
          }

          try {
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
                auth.userId,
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
            return;
          } catch {
            await persistFallbackTriage();
            return;
          }
        }

        // Developer Mode: direct live LLM triage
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
            auth.userId,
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
