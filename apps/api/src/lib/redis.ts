import Redis from "ioredis";
import { logger } from "./logger";

/**
 * Creates an ioredis client configured for resilient connections and BullMQ-compatible behavior.
 */
export function createRedisClient(
  redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379",
  options: { lazyConnect?: boolean; maxRetriesPerRequest?: number | null } = {},
): Redis {
  const client = new Redis(redisUrl, {
    connectTimeout: 2000,
    lazyConnect: options.lazyConnect ?? false,
    maxRetriesPerRequest: options.maxRetriesPerRequest ?? 1,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  client.on("error", (err) => {
    logger.warn({ err: err.message }, "Redis connection error");
  });

  return client;
}
