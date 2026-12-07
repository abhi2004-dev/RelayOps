import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type Redis from "ioredis";
import type { Pool } from "pg";
import type { DashboardStats } from "@relayops/shared";
import { emailQueue } from "../queue/emailQueue";
import { getRateLimitWindowInfo } from "../queue/rateLimiter";
import { extractExplicitUserId } from "./userScope";

export interface StatsRouterDeps {
  pool: Pool;
  redis: Pick<Redis, "get">;
  getQueueCounts?: () => Promise<Record<string, number>>;
}

interface JobStatsRow {
  scheduled: number;
  processing: number;
  sent: number;
  failed: number;
}

export function createStatsRouter(deps: StatsRouterDeps): Router {
  const router = Router();
  const getQueueCounts =
    deps.getQueueCounts ?? (() => emailQueue.getJobCounts());

  router.get(
    "/stats",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res
            .status(400)
            .json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        const scopedUserId =
          explicit.kind === "ok" ? explicit.userId : undefined;
        const userFilter = scopedUserId ? "WHERE user_id = $1" : "";
        const params = scopedUserId ? [scopedUserId] : [];

        const [jobStatsResult, campaignCountResult, senderResult, queueCounts] =
          await Promise.all([
            deps.pool.query<JobStatsRow>(
              `SELECT
                 COUNT(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
                 COUNT(*) FILTER (WHERE status = 'processing')::int AS processing,
                 COUNT(*) FILTER (WHERE status = 'sent')::int AS sent,
                 COUNT(*) FILTER (WHERE status = 'failed')::int AS failed
               FROM email_jobs
               ${userFilter}`,
              params,
            ),
            deps.pool.query<{ total_campaigns: number }>(
              `SELECT COUNT(*)::int AS total_campaigns
               FROM campaigns
               ${userFilter}`,
              params,
            ),
            deps.pool.query<{ id: string; hourly_limit: number }>(
              `SELECT id, hourly_limit
               FROM senders
               ${userFilter}
               ORDER BY created_at ASC
               LIMIT 1`,
              params,
            ),
            getQueueCounts().catch(
              () => ({}) as Record<string, number>,
            ),
          ]);

        const sender = senderResult.rows[0];
        let currentHourSent = 0;

        if (sender) {
          const { windowKey } = getRateLimitWindowInfo(sender.id);
          try {
            const rawCount = await deps.redis.get(windowKey);
            currentHourSent = rawCount ? Number(rawCount) || 0 : 0;
          } catch {
            currentHourSent = 0;
          }
        }

        const row = jobStatsResult.rows[0];
        const stats: DashboardStats = {
          scheduled: Number(row?.scheduled ?? 0),
          processing: Number(row?.processing ?? 0),
          sent: Number(row?.sent ?? 0),
          failed: Number(row?.failed ?? 0),
          totalCampaigns: Number(
            campaignCountResult.rows[0]?.total_campaigns ?? 0,
          ),
          currentHourSent,
          hourlyLimit: Number(sender?.hourly_limit ?? 50),
          queueCounts,
        };

        res.json(stats);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
