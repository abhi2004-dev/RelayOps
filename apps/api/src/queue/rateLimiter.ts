import type Redis from "ioredis";

export const RATE_LIMIT_HITS_REDIS_KEY = "metrics:rate_limit_hits_total";

const DEFAULT_WINDOW_TTL_SECONDS = 7200;
const HOUR_MS = 3_600_000;

export const HOURLY_RATE_LIMIT_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])

local current = tonumber(redis.call('GET', key) or '0')
if current >= limit then
  return {0, current}
end

local newCount = redis.call('INCR', key)
if newCount == 1 then
  redis.call('EXPIRE', key, ttl)
end

return {1, newCount}
`;

export const REFUND_HOURLY_LIMIT_LUA = `
local key = KEYS[1]
local current = tonumber(redis.call('GET', key) or '0')
if current > 0 then
  return redis.call('DECR', key)
end
return 0
`;

export interface RateLimitCheckResult {
  allowed: boolean;
  currentCount: number;
  windowKey: string;
  nextHourStartMs: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatUtcHourWindow(nowMs: number): string {
  const date = new Date(nowMs);
  return (
    String(date.getUTCFullYear()) +
    pad2(date.getUTCMonth() + 1) +
    pad2(date.getUTCDate()) +
    pad2(date.getUTCHours())
  );
}

export function getRateLimitWindowInfo(
  senderId: string,
  nowMs = Date.now(),
  windowSeconds = 3600,
): { windowKey: string; nextHourStartMs: number; ttlSeconds: number } {
  const safeWindowSeconds =
    Number.isFinite(windowSeconds) && windowSeconds > 0
      ? Math.floor(windowSeconds)
      : 3600;

  if (safeWindowSeconds === 3600) {
    const hourBucket = formatUtcHourWindow(nowMs);
    const windowKey = `rate:${senderId}:${hourBucket}`;
    const nextHourStartMs = (Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS;
    return { windowKey, nextHourStartMs, ttlSeconds: DEFAULT_WINDOW_TTL_SECONDS };
  }

  const windowMs = safeWindowSeconds * 1000;
  const bucket = Math.floor(nowMs / windowMs);
  const windowKey = `rate:demo:${senderId}:${bucket}`;
  const nextHourStartMs = (bucket + 1) * windowMs;
  const ttlSeconds = Math.max(120, safeWindowSeconds * 4);
  return { windowKey, nextHourStartMs, ttlSeconds };
}

/**
 * Atomically checks and increments a sender's rate-limit counter in Redis.
 * Developer Mode uses `windowSeconds = 3600` (`rate:<senderId>:<YYYYMMDDHH>`).
 * Guest Mode uses `windowSeconds = 60` (`rate:demo:<senderId>:<epochMinute>`).
 * When current >= limit, returns allowed=false without incrementing.
 */
export async function checkAndConsumeHourlyLimit(
  redis: Pick<Redis, "eval">,
  senderId: string,
  limit: number,
  nowMs = Date.now(),
  windowSeconds = 3600,
): Promise<RateLimitCheckResult> {
  const safeLimit = Math.max(1, Math.floor(limit));
  const { windowKey, nextHourStartMs, ttlSeconds } = getRateLimitWindowInfo(
    senderId,
    nowMs,
    windowSeconds,
  );

  const raw = (await redis.eval(
    HOURLY_RATE_LIMIT_LUA,
    1,
    windowKey,
    safeLimit,
    ttlSeconds,
  )) as [number | string, number | string];

  const allowed = Number(raw[0]) === 1;
  const currentCount = Number(raw[1]);

  return {
    allowed,
    currentCount,
    windowKey,
    nextHourStartMs,
  };
}

function resolveRateLimitKey(senderId: string, windowKey: string): string {
  if (windowKey.startsWith("rate:")) {
    return windowKey;
  }
  return `rate:${senderId}:${windowKey}`;
}

/**
 * Atomically refunds 1 unit from a sender's hourly counter if current > 0.
 * Used when an email fails before delivery so retries do not burn send quota.
 */
export async function refundHourlyLimit(
  redis: Pick<Redis, "eval">,
  senderId: string,
  windowKey: string,
): Promise<number> {
  const key = resolveRateLimitKey(senderId, windowKey);
  const nextCount = await redis.eval(REFUND_HOURLY_LIMIT_LUA, 1, key);
  return Number(nextCount);
}

/**
 * Marks a Slack notification key once per sender per hour window using SET NX EX.
 * Returns true only for the first call in that window.
 */
export async function shouldNotifySlackRateLimit(
  redis: Pick<Redis, "set">,
  senderId: string,
  windowKey: string,
): Promise<boolean> {
  const dedupeKey = `slack_notified:${senderId}:${windowKey}`;
  const result = await redis.set(
    dedupeKey,
    "1",
    "EX",
    DEFAULT_WINDOW_TTL_SECONDS,
    "NX",
  );
  return result === "OK";
}
