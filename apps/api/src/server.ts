import crypto from "node:crypto";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { ExpressAdapter } from "@bull-board/express";
import cors from "cors";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import type Redis from "ioredis";
import type { Pool } from "pg";
import {
  HealthResponseSchema,
  type DependencyStatus,
  type HealthResponse,
} from "@relayops/shared";
import type { GenerateContentFn } from "./agent/gemini";
import { runMigrations } from "./db/migrate";
import { createPgPool } from "./db/pool";
import { loadEnv } from "./lib/env";
import { logger } from "./lib/logger";
import { createRedisClient } from "./lib/redis";
import {
  closeEmailQueue,
  emailQueue,
  type EnqueueEmailJobFn,
} from "./queue/emailQueue";
import type { ReconcileJobHandle } from "./queue/reconcile";
import { createAgentRouter } from "./routes/agent";
import { createCampaignsRouter } from "./routes/campaigns";
import { createEmailsRouter } from "./routes/emails";
import { createGuestRouter } from "./routes/guest";
import { createMetricsRouter } from "./routes/metrics";
import { createSandboxRouter } from "./routes/sandbox";
import { createSlackRouter } from "./routes/slack";
import { createStatsRouter } from "./routes/stats";
import { createUsersRouter } from "./routes/users";
import { createAuthMiddleware } from "./middleware/auth";

loadEnv();

const HEALTH_TIMEOUT_MS = 2000;

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function bullBoardBasicAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const expectedPass = process.env.BULL_BOARD_PASS?.trim();
  if (!expectedPass) {
    res.status(503).json({
      error: "Admin endpoint disabled because BULL_BOARD_PASS is not configured",
    });
    return;
  }

  const expectedUser = process.env.BULL_BOARD_USER?.trim() || "admin";
  const authHeader = req.headers.authorization;

  if (!authHeader || !/^Basic\s+/i.test(authHeader)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="RelayOps Admin"');
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const encoded = authHeader.replace(/^Basic\s+/i, "").trim();
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const separatorIndex = decoded.indexOf(":");

  if (separatorIndex === -1) {
    res.setHeader("WWW-Authenticate", 'Basic realm="RelayOps Admin"');
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const suppliedUser = decoded.slice(0, separatorIndex);
  const suppliedPass = decoded.slice(separatorIndex + 1);

  if (
    !timingSafeEqualString(suppliedUser, expectedUser) ||
    !timingSafeEqualString(suppliedPass, expectedPass)
  ) {
    res.setHeader("WWW-Authenticate", 'Basic realm="RelayOps Admin"');
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  next();
}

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
  getQueueJob?: (jobId: string) => Promise<ReconcileJobHandle | undefined | null>;
  getQueueCounts?: () => Promise<Record<string, number>>;
  generateContent?: GenerateContentFn;
  fetchFn?: typeof fetch;
}): Express {
  const app = express();

  app.set("trust proxy", 1);
  app.use(
    helmet({
      contentSecurityPolicy: false,
    }),
  );
  app.use(cors());
  app.use(express.json({ limit: "2mb" }));

  const generalApiLimiter = rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) =>
      req.path === "/health" ||
      req.path === "/stats" ||
      req.path.startsWith("/agent"),
    message: { error: "Too many API requests; please retry shortly." },
  });

  const agentApiLimiter = rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many AI agent requests; please retry shortly." },
  });

  app.use("/api/agent", agentApiLimiter);
  app.use("/api", generalApiLimiter);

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

  app.use("/api", createAuthMiddleware(deps.pool));

  app.use(
    "/api",
    createGuestRouter({
      pool: deps.pool,
      redis: deps.redis,
      enqueueEmailJob: deps.enqueueEmailJob,
      getQueueJob: deps.getQueueJob,
      fetchFn: deps.fetchFn,
    }),
  );
  app.use("/api", createSandboxRouter({ pool: deps.pool }));

  app.use(
    "/api",
    createCampaignsRouter({
      pool: deps.pool,
      enqueueEmailJob: deps.enqueueEmailJob,
      getQueueJob: deps.getQueueJob,
    }),
  );
  app.use("/api", createEmailsRouter({ pool: deps.pool }));
  app.use("/api", createUsersRouter({ pool: deps.pool }));
  app.use(
    "/api",
    createStatsRouter({
      pool: deps.pool,
      redis: deps.redis,
      getQueueCounts: deps.getQueueCounts,
    }),
  );
  app.use("/api", createSlackRouter({ pool: deps.pool }));
  app.use(
    "/api",
    createAgentRouter({
      pool: deps.pool,
      redis: deps.redis,
      enqueueEmailJob: deps.enqueueEmailJob,
      generateContent: deps.generateContent,
      fetchFn: deps.fetchFn,
    }),
  );

  app.use(
    "/metrics",
    bullBoardBasicAuth,
    createMetricsRouter({
      pool: deps.pool,
      redis: deps.redis,
      getQueueCounts: deps.getQueueCounts,
    }),
  );

  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath("/admin/queues");
  createBullBoard({
    queues: [new BullMQAdapter(emailQueue)],
    serverAdapter,
  });
  app.use("/admin/queues", bullBoardBasicAuth, serverAdapter.getRouter());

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
