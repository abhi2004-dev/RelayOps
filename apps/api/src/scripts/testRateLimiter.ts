import assert from "node:assert/strict";
import Redis from "ioredis";
import { loadEnv } from "../lib/env";
import {
  checkAndConsumeHourlyLimit,
  refundHourlyLimit,
  shouldNotifySlackRateLimit,
} from "../queue/rateLimiter";

loadEnv();

async function main(): Promise<void> {
  const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
  const redis = new Redis(redisUrl, {
    connectTimeout: 3000,
    maxRetriesPerRequest: 1,
  });

  const senderId = `test-sender-${Date.now()}`;
  const limit = 3;
  const hour1Ts = Date.UTC(2026, 11, 7, 10, 59, 50); // 2026-12-07T10:59:50Z
  const hour2Ts = Date.UTC(2026, 11, 7, 11, 0, 5); // 2026-12-07T11:00:05Z

  const createdKeys: string[] = [];

  try {
    await redis.ping();

    // 1. Consume up to the exact limit in hour 1
    for (let expected = 1; expected <= limit; expected += 1) {
      const res = await checkAndConsumeHourlyLimit(
        redis,
        senderId,
        limit,
        hour1Ts,
      );
      if (!createdKeys.includes(res.windowKey)) {
        createdKeys.push(res.windowKey);
      }
      assert.equal(res.allowed, true, `Call ${expected} should be allowed`);
      assert.equal(res.currentCount, expected);
      assert.equal(res.windowKey, `rate:${senderId}:2026120710`);
      assert.equal(res.nextHourStartMs, Date.UTC(2026, 11, 7, 11, 0, 0));
    }

    // 2. Subsequent call in hour 1 must be rejected WITHOUT incrementing Redis counter
    const rejected = await checkAndConsumeHourlyLimit(
      redis,
      senderId,
      limit,
      hour1Ts + 1000,
    );
    assert.equal(rejected.allowed, false);
    assert.equal(rejected.currentCount, limit);
    const rawHour1Count = await redis.get(rejected.windowKey);
    assert.equal(rawHour1Count, String(limit));

    // 2b. Refund decrements by 1 and does not underflow below 0
    const refundedCount = await refundHourlyLimit(
      redis,
      senderId,
      rejected.windowKey,
    );
    assert.equal(refundedCount, limit - 1);
    const reacquired = await checkAndConsumeHourlyLimit(
      redis,
      senderId,
      limit,
      hour1Ts + 1500,
    );
    assert.equal(reacquired.allowed, true);
    assert.equal(reacquired.currentCount, limit);

    // 3. Slack notification dedupe must allow only once per sender + windowKey
    const slackKey = `slack_notified:${senderId}:${rejected.windowKey}`;
    createdKeys.push(slackKey);
    const firstAlert = await shouldNotifySlackRateLimit(
      redis,
      senderId,
      rejected.windowKey,
    );
    const secondAlert = await shouldNotifySlackRateLimit(
      redis,
      senderId,
      rejected.windowKey,
    );
    assert.equal(firstAlert, true);
    assert.equal(secondAlert, false);

    // 4. Crossing into hour 2 yields a fresh window and allowance
    const nextHourRes = await checkAndConsumeHourlyLimit(
      redis,
      senderId,
      limit,
      hour2Ts,
    );
    createdKeys.push(nextHourRes.windowKey);
    assert.equal(nextHourRes.allowed, true);
    assert.equal(nextHourRes.currentCount, 1);
    assert.equal(nextHourRes.windowKey, `rate:${senderId}:2026120711`);
    assert.equal(nextHourRes.nextHourStartMs, Date.UTC(2026, 11, 7, 12, 0, 0));

    console.log("Rate limiter Lua test passed across hour-window boundary!");
  } finally {
    if (createdKeys.length > 0) {
      await redis.del(...createdKeys).catch(() => {});
    }
    await redis.quit().catch(() => redis.disconnect());
  }
}

main().catch((err) => {
  console.error("Rate limiter test failed:", err);
  process.exit(1);
});
