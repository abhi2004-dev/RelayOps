import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { CreateCampaignSchema } from "@relayops/shared";
import {
  mapCampaignRow,
  mapCampaignWithCountsRow,
  mapEmailJobRow,
  mapSenderRow,
  type CampaignRow,
  type CampaignWithCountsRow,
  type EmailJobRow,
  type SenderRow,
} from "../db/mappers";
import {
  emailQueue,
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "../queue/emailQueue";
import type { ReconcileJobHandle } from "../queue/reconcile";
import {
  enqueueCreatedEmailJobs,
  insertCampaignAndJobsTx,
  resolveCampaignSender,
} from "../services/campaigns";
import { extractExplicitUserId } from "./userScope";

const UuidSchema = z.string().uuid();

export interface CampaignsRouterDeps {
  pool: Pool;
  enqueueEmailJob?: EnqueueEmailJobFn;
  getQueueJob?: (jobId: string) => Promise<ReconcileJobHandle | undefined | null>;
}

export function createCampaignsRouter(deps: CampaignsRouterDeps): Router {
  const router = Router();
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;
  const getQueueJob =
    deps.getQueueJob ?? ((jobId: string) => emailQueue.getJob(jobId));

  router.get(
    "/senders",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res.status(400).json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        const result = explicit.kind === "ok"
          ? await deps.pool.query<SenderRow>(
              `SELECT
                 id,
                 user_id,
                 email,
                 name,
                 hourly_limit,
                 sending_mode,
                 oauth_connected_at,
                 (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
                 created_at
               FROM senders
               WHERE user_id = $1
               ORDER BY created_at ASC`,
              [explicit.userId],
            )
          : await deps.pool.query<SenderRow>(
              `SELECT
                 id,
                 user_id,
                 email,
                 name,
                 hourly_limit,
                 sending_mode,
                 oauth_connected_at,
                 (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
                 created_at
               FROM senders
               ORDER BY created_at ASC`,
            );

        res.json({ senders: result.rows.map(mapSenderRow) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/campaigns",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res.status(400).json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        const whereClause = explicit.kind === "ok" ? "WHERE c.user_id = $1" : "";
        const params = explicit.kind === "ok" ? [explicit.userId] : [];

        const result = await deps.pool.query<CampaignWithCountsRow>(
          `SELECT
             c.id,
             c.user_id,
             c.sender_id,
             c.name,
             c.subject,
             c.body,
             c.start_at,
             c.delay_ms,
             c.hourly_limit,
             c.status,
             c.created_at,
             COUNT(j.id)::int AS total,
             COUNT(j.id) FILTER (WHERE j.status = 'scheduled')::int AS scheduled,
             COUNT(j.id) FILTER (WHERE j.status = 'processing')::int AS processing,
             COUNT(j.id) FILTER (WHERE j.status = 'sent')::int AS sent,
             COUNT(j.id) FILTER (WHERE j.status = 'failed')::int AS failed,
             COUNT(j.id) FILTER (WHERE j.status = 'cancelled')::int AS cancelled
           FROM campaigns c
           LEFT JOIN email_jobs j ON j.campaign_id = c.id
           ${whereClause}
           GROUP BY c.id
           ORDER BY c.created_at DESC`,
          params,
        );

        res.json({ campaigns: result.rows.map(mapCampaignWithCountsRow) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/campaigns",
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = CreateCampaignSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid campaign payload",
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
        let campaignRow: CampaignRow;
        let jobRows: EmailJobRow[];

        try {
          await client.query("BEGIN");
          const created = await insertCampaignAndJobsTx(
            client,
            sender,
            input,
            startAtMs,
          );
          campaignRow = created.campaignRow;
          jobRows = created.jobRows;
          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        await enqueueCreatedEmailJobs(jobRows, enqueue);

        const jobs = jobRows.map(mapEmailJobRow);
        res.status(201).json({
          campaign: mapCampaignRow(campaignRow),
          jobCount: jobs.length,
          jobs,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/campaigns/:id/cancel",
    async (req: Request, res: Response, next: NextFunction) => {
      const idCheck = UuidSchema.safeParse(req.params.id);
      if (!idCheck.success) {
        res.status(400).json({ error: "Invalid campaign ID" });
        return;
      }

      const campaignId = idCheck.data;
      const client = await deps.pool.connect();
      let cancelledJobIds: string[] = [];

      try {
        await client.query("BEGIN");

        const existingCampaign = await client.query<{ id: string }>(
          "SELECT id FROM campaigns WHERE id = $1 FOR UPDATE",
          [campaignId],
        );

        if (!existingCampaign.rows[0]) {
          await client.query("ROLLBACK");
          res.status(404).json({ error: "Campaign not found" });
          return;
        }

        const cancelledJobsResult = await client.query<{ id: string }>(
          `UPDATE email_jobs
           SET status = 'cancelled',
               updated_at = NOW()
           WHERE campaign_id = $1
             AND status = 'scheduled'
           RETURNING id`,
          [campaignId],
        );
        cancelledJobIds = cancelledJobsResult.rows.map((r) => r.id);

        await client.query(
          "UPDATE campaigns SET status = 'cancelled' WHERE id = $1",
          [campaignId],
        );

        await client.query("COMMIT");
      } catch (txErr) {
        await client.query("ROLLBACK");
        next(txErr);
        return;
      } finally {
        client.release();
      }

      await Promise.allSettled(
        cancelledJobIds.map(async (jobId) => {
          const queueJob = await getQueueJob(jobId);
          if (queueJob) {
            await queueJob.remove();
          }
        }),
      );

      res.json({
        campaignId,
        cancelledCount: cancelledJobIds.length,
      });
    },
  );

  return router;
}
