import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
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
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "../queue/emailQueue";
import { extractExplicitUserId } from "./userScope";

export interface CampaignsRouterDeps {
  pool: Pool;
  enqueueEmailJob?: EnqueueEmailJobFn;
}

export function createCampaignsRouter(deps: CampaignsRouterDeps): Router {
  const router = Router();
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;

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
              `SELECT id, user_id, email, name, hourly_limit, created_at
               FROM senders
               WHERE user_id = $1
               ORDER BY created_at ASC`,
              [explicit.userId],
            )
          : await deps.pool.query<SenderRow>(
              `SELECT id, user_id, email, name, hourly_limit, created_at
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
             COUNT(j.id) FILTER (WHERE j.status = 'failed')::int AS failed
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
        const senderResult = input.senderId
          ? await deps.pool.query<{ id: string; user_id: string }>(
              "SELECT id, user_id FROM senders WHERE id = $1 LIMIT 1",
              [input.senderId],
            )
          : await deps.pool.query<{ id: string; user_id: string }>(
              "SELECT id, user_id FROM senders ORDER BY created_at ASC LIMIT 1",
            );

        const sender = senderResult.rows[0];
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

          const insertedCampaign = await client.query<CampaignRow>(
            `INSERT INTO campaigns (
               user_id, sender_id, name, subject, body, start_at, delay_ms, hourly_limit
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
              sender.user_id,
              sender.id,
              input.name,
              input.subject,
              input.body,
              new Date(startAtMs).toISOString(),
              input.delayMs,
              input.hourlyLimit,
            ],
          );
          campaignRow = insertedCampaign.rows[0];

          const recipientList = input.recipients;
          const scheduledAtList = recipientList.map((_, index) =>
            new Date(startAtMs + index * input.delayMs).toISOString(),
          );

          const insertedJobs = await client.query<EmailJobRow>(
            `INSERT INTO email_jobs (
               campaign_id, user_id, sender_id, recipient, subject, body, scheduled_at
             )
             SELECT $1, $2, $3, t.recipient, $4, $5, t.scheduled_at
             FROM UNNEST($6::text[], $7::timestamptz[]) AS t(recipient, scheduled_at)
             RETURNING *`,
            [
              campaignRow.id,
              sender.user_id,
              sender.id,
              input.subject,
              input.body,
              recipientList,
              scheduledAtList,
            ],
          );
          jobRows = insertedJobs.rows;

          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        await Promise.all(
          jobRows.map((row) =>
            enqueue({
              id: row.id,
              scheduledAt: new Date(row.scheduled_at),
            }),
          ),
        );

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

  return router;
}
