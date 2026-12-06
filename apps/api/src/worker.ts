import { loadEnv } from "./lib/env";
import { logger } from "./lib/logger";
import { createRedisClient } from "./lib/redis";

loadEnv();

const workerLogger = logger.child({ component: "relayops-worker" });

async function bootWorker(): Promise<void> {
  const redis = createRedisClient(undefined, {
    maxRetriesPerRequest: null,
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    workerLogger.info({ signal }, "Shutting down RelayOps worker");
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  await redis.ping();
  workerLogger.info("RelayOps worker booted");
}

bootWorker().catch((err) => {
  workerLogger.error({ err }, "RelayOps worker failed to boot");
  process.exit(1);
});
