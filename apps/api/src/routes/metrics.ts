import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { collectDefaultMetrics, Gauge, Registry } from "prom-client";
import { emailQueue } from "../queue/emailQueue";
import { RATE_LIMIT_HITS_REDIS_KEY } from "../queue/rateLimiter";

const EMAIL_STATUSES = [
  "scheduled",
  "processing",
  "sent",
  "failed",
  "cancelled",
] as const;

const QUEUE_STATES = [
  "waiting",
  "active",
  "delayed",
  "completed",
  "failed",
] as const;

export interface MetricsRouterDeps {
  pool: Pool;
  redis: Pick<Redis, "get">;
  getQueueCounts?: () => Promise<Record<string, number>>;
}

export function createMetricsRouter(deps: MetricsRouterDeps): Router {
  const router = Router();
  const getQueueCounts =
    deps.getQueueCounts ?? (() => emailQueue.getJobCounts());

  const registry = new Registry();
  collectDefaultMetrics({ register: registry });

  const emailJobsGauge = new Gauge({
    name: "relayops_email_jobs_total",
    help: "Total email jobs in Postgres partitioned by status",
    labelNames: ["status"] as const,
    registers: [registry],
  });

  const queueJobsGauge = new Gauge({
    name: "relayops_queue_jobs",
    help: "Current BullMQ email-delivery queue job counts by state",
    labelNames: ["state"] as const,
    registers: [registry],
  });

  const rateLimitHitsGauge = new Gauge({
    name: "relayops_rate_limit_hits_total",
    help: "Cumulative count of jobs deferred by the per-sender hourly Lua limiter",
    registers: [registry],
  });

  const agentRunsGauge = new Gauge({
    name: "relayops_agent_runs_total",
    help: "Total AI agent runs partitioned by run_type and status",
    labelNames: ["run_type", "status"] as const,
    registers: [registry],
  });

  const agentTokensGauge = new Gauge({
    name: "relayops_agent_tokens_total",
    help: "Cumulative AI agent input and output tokens across all runs",
    registers: [registry],
  });

  const agentCostGauge = new Gauge({
    name: "relayops_agent_cost_usd_total",
    help: "Cumulative estimated USD cost across all AI agent runs",
    registers: [registry],
  });

  router.get("/", async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [
        emailStatusRes,
        agentBreakdownRes,
        agentTotalsRes,
        queueCounts,
        rateLimitHitsRaw,
      ] = await Promise.all([
        deps.pool.query<{ status: string; count: number }>(
          "SELECT status, COUNT(*)::int AS count FROM email_jobs GROUP BY status",
        ),
        deps.pool.query<{ run_type: string; status: string; count: number }>(
          "SELECT run_type, status, COUNT(*)::int AS count FROM agent_runs GROUP BY run_type, status",
        ),
        deps.pool.query<{ total_tokens: number; total_cost_usd: string | number }>(
          `SELECT
             COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS total_tokens,
             COALESCE(SUM(estimated_cost_usd), 0)::numeric AS total_cost_usd
           FROM agent_runs`,
        ),
        getQueueCounts().catch(() => ({}) as Record<string, number>),
        deps.redis.get(RATE_LIMIT_HITS_REDIS_KEY).catch(() => null),
      ]);

      emailJobsGauge.reset();
      const emailCountByStatus = new Map<string, number>(
        emailStatusRes.rows.map((r) => [r.status, Number(r.count)]),
      );
      for (const status of EMAIL_STATUSES) {
        emailJobsGauge.set({ status }, emailCountByStatus.get(status) ?? 0);
      }

      queueJobsGauge.reset();
      for (const state of QUEUE_STATES) {
        queueJobsGauge.set({ state }, Number(queueCounts[state] ?? 0));
      }

      rateLimitHitsGauge.set(
        rateLimitHitsRaw ? Number(rateLimitHitsRaw) || 0 : 0,
      );

      agentRunsGauge.reset();
      for (const row of agentBreakdownRes.rows) {
        agentRunsGauge.set(
          { run_type: row.run_type, status: row.status },
          Number(row.count),
        );
      }

      const totals = agentTotalsRes.rows[0];
      agentTokensGauge.set(Number(totals?.total_tokens ?? 0));
      agentCostGauge.set(Number(totals?.total_cost_usd ?? 0));

      res.set("Content-Type", registry.contentType);
      res.send(await registry.metrics());
    } catch (err) {
      next(err);
    }
  });

  return router;
}
