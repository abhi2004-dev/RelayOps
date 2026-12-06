import cors from "cors";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type Redis from "ioredis";
import type { Pool } from "pg";
import {
  HealthResponseSchema,
  type DependencyStatus,
  type HealthResponse,
} from "@relayops/shared";
import { runMigrations } from "./db/migrate";
import { createPgPool } from "./db/pool";
import { loadEnv } from "./lib/env";
import { logger } from "./lib/logger";
import { createRedisClient } from "./lib/redis";
import {
  closeEmailQueue,
  type EnqueueEmailJobFn,
} from "./queue/emailQueue";
import { createCampaignsRouter } from "./routes/campaigns";
import { createEmailsRouter } from "./routes/emails";

loadEnv();

const HEALTH_TIMEOUT_MS = 2000;

async function checkWithTimeout(
  probe: () => Promise<unknown>,
  timeoutMs = HEALTH_TIMEOUT_MS,
): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      probe(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Health probe timed out")),
          timeoutMs,
        );
      }),
    ]);
    return "up";
  } catch {
    return "down";
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createApp(deps: {
  pool: Pool;
  redis: Redis;
  enqueueEmailJob?: EnqueueEmailJobFn;
}): Express {
  const app = express();

  app.use(cors());
  app.use(express.json());

  app.get("/api/health", async (_req: Request, res: Response) => {
    const [db, redis] = await Promise.all([
      checkWithTimeout(() => deps.pool.query("SELECT 1")),
      checkWithTimeout(async () => {
        const pong = await deps.redis.ping();
        if (pong !== "PONG") {
          throw new Error(`Unexpected Redis PING response: ${pong}`);
        }
      }),
    ]);

    const healthy = db === "up" && redis === "up";
    const payload: HealthResponse = HealthResponseSchema.parse({
      service: "relayops-api",
      status: healthy ? "ok" : "degraded",
      db,
      redis,
      timestamp: new Date().toISOString(),
    });

    res.status(healthy ? 200 : 503).json(payload);
  });

  app.use(
    "/api",
    createCampaignsRouter({
      pool: deps.pool,
      enqueueEmailJob: deps.enqueueEmailJob,
    }),
  );
  app.use("/api", createEmailsRouter({ pool: deps.pool }));

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      logger.error({ err }, "Unhandled API error");
      res.status(500).json({ error: "Internal server error" });
    },
  );

  return app;
}

async function startServer(): Promise<void> {
  const port = Number(process.env.PORT) || 4000;
  const pool = createPgPool();
  const redis = createRedisClient();

  await runMigrations(pool);

  const app = createApp({ pool, redis });

  const server = app.listen(port, () => {
    logger.info({ port }, "RelayOps API listening");
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down RelayOps API");

    server.close(async () => {
      await Promise.allSettled([
        closeEmailQueue(),
        pool.end(),
        redis.quit(),
      ]);
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

if (require.main === module) {
  startServer().catch((err) => {
    logger.error({ err }, "RelayOps API failed to start");
    process.exit(1);
  });
}
