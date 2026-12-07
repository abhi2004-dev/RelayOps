import Redis from "ioredis";
import { logger } from "./logger";

/**
 * Creates a standard ioredis client for non-blocking commands (health checks,
 * Lua rate limiting, and Slack dedupe keys).
 */
export function createRedisClient(
  redisUrl = process.env.REDIS_URL || "redis://localhost:6379",
  options: { lazyConnect?: boolean; maxRetriesPerRequest?: number | null } = {},
): Redis {
  const maxRetriesPerRequest =
    options.maxRetriesPerRequest !== undefined
      ? options.maxRetriesPerRequest
      : 1;

  const client = new Redis(redisUrl, {
    connectTimeout: 2000,
    lazyConnect: options.lazyConnect ?? false,
    maxRetriesPerRequest,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  client.on("error", (err) => {
    logger.warn({ err: err.message }, "Redis connection error");
  });

  return client;
}

/**
 * Creates a dedicated ioredis connection configured for BullMQ Queue and Worker
 * instances (requires maxRetriesPerRequest: null and enableReadyCheck: false).
 */
export function createBullMQConnection(
  redisUrl = process.env.REDIS_URL || "redis://localhost:6379",
): Redis {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  client.on("error", (err) => {
    logger.warn({ err: err.message }, "BullMQ Redis connection error");
  });

  return client;
}
