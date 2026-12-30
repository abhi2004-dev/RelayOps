import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { createApp } from "../server";
import { closeEmailQueue } from "../queue/emailQueue";
import { getRateLimitWindowInfo } from "../queue/rateLimiter";
import { reconcileScheduledJobs } from "../queue/reconcile";
import {
  GmailTokenExpiredError,
  sendViaSandboxCapture,
} from "../services/mailer";
import {
  GUEST_SESSION_COOKIE_NAME,
  signDevToken,
  signGuestToken,
  verifyDevToken,
  verifyGuestToken,
} from "../utils/guestToken";
import { createEmailJobProcessor } from "../worker";

function createFakeRedis() {
  const kv = new Map<string, string>();
  const evalMock = async (
    script: string,
    numKeys: number,
    ...args: Array<string | number>
  ) => {
    const keys = args.slice(0, numKeys).map(String);
    const argv = args.slice(numKeys).map(Number);

    // 3-key guest tri-quota Lua
    if (numKeys === 3 && script.includes("sKey")) {
      const [sKey, iKey, gKey] = keys;
      const [sLim, iLim, gLim] = argv;
      const sCur = Number(kv.get(sKey) ?? "0");
      if (sCur >= sLim) return [0, "session"];
      const iCur = Number(kv.get(iKey) ?? "0");
      if (iCur >= iLim) return [0, "ip"];
      const gCur = Number(kv.get(gKey) ?? "0");
      if (gCur >= gLim) return [0, "global"];
      kv.set(sKey, String(sCur + 1));
      kv.set(iKey, String(iCur + 1));
      kv.set(gKey, String(gCur + 1));
      return [1, "ok"];
    }

    // Standard single-key Lua rate limiter
    const key = keys[0];
    const limit = argv[0];
    if (script.includes("DECR")) {
      const cur = Number(kv.get(key) ?? "0");
      if (cur > 0) {
        kv.set(key, String(cur - 1));
        return cur - 1;
      }
      return 0;
    }

    const cur = Number(kv.get(key) ?? "0");
    if (cur >= limit) return [0, cur];
    kv.set(key, String(cur + 1));
    return [1, cur + 1];
  };

  return {
    kv,
    get: async (key: string) => kv.get(key) ?? null,
    set: async (key: string, val: string) => {
      kv.set(key, val);
      return "OK";
    },
    incr: async (key: string) => {
      const next = Number(kv.get(key) ?? "0") + 1;
      kv.set(key, String(next));
      return next;
    },
    ping: async () => "PONG",
    eval: evalMock,
    scan: async (_cursor: string, _matchKw: string, pattern: string) => {
      const prefix = pattern.replace(/\*$/, "");
      const matched = Array.from(kv.keys()).filter((k) => k.startsWith(prefix));
      return ["0", matched] as [string, string[]];
    },
    del: async (...keys: string[]) => {
      let deleted = 0;
      for (const k of keys) {
        if (kv.delete(k)) deleted += 1;
      }
      return deleted;
    },
  };
}

async function runTests(): Promise<void> {
  process.env.NEXTAUTH_SECRET = "test-secret-for-verify-sandbox-guard";

  // 1. Token Signing & Verification
  const guestId = crypto.randomUUID();
  const devId = crypto.randomUUID();
  const guestToken = signGuestToken({
    guestUserId: guestId,
    exp: Date.now() + 60_000,
  });
  const verifiedGuest = verifyGuestToken(guestToken);
  assert.equal(verifiedGuest?.guestUserId, guestId);
  assert.equal(
    verifyGuestToken(guestToken.slice(0, -4) + "abcd"),
    null,
    "Tampered guest token must fail verification",
  );
  assert.equal(
    verifyGuestToken(
      signGuestToken({ guestUserId: guestId, exp: Date.now() - 1000 }),
    ),
    null,
    "Expired guest token must fail verification",
  );
  const devToken = signDevToken(devId);
  assert.equal(verifyDevToken(devToken)?.devUserId, devId);

  // 2. Sandbox Stream Transport (Zero External Network Calls)
  const captured = await sendViaSandboxCapture({
    fromEmail: "demo-sender@sandbox.relayops.local",
    fromName: "RelayOps Sandbox Sender",
    to: "maya.chen@orbital-fintech.example.com",
    subject: "Sandbox Isolation Verification",
    body: "Hello from sandbox streamTransport.",
    jobId: "job-123",
  });
  assert.equal(captured.headersJson["x-relayops-delivery"], "sandbox");
  assert.equal(captured.headersJson["x-relayops-job-id"], "job-123");
  assert.ok(captured.rawMime.includes("Sandbox Isolation Verification"));

  // 3. Parameterized Lua Window Keys
  const nowMs = Date.UTC(2026, 11, 30, 14, 23, 15);
  const devWin = getRateLimitWindowInfo("sender-1", nowMs, 3600);
  assert.equal(devWin.windowKey, "rate:sender-1:2026123014");
  const guestWin = getRateLimitWindowInfo("sender-1", nowMs, 60);
  assert.ok(guestWin.windowKey.startsWith("rate:demo:sender-1:"));
  assert.equal(guestWin.nextHourStartMs - nowMs, 45_000);

  // 4. Worker Hard Sandbox Guard (Defense-in-Depth)
  const guestSenderId = crypto.randomUUID();
  const devSenderId = crypto.randomUUID();
  const jobTamperedId = crypto.randomUUID();
  const jobExpiredId = crypto.randomUUID();
  const jobSandboxId = crypto.randomUUID();
  const jobOAuthExpiredId = crypto.randomUUID();

  let externalSendCalled = false;
  const recordedQueries: Array<{ sql: string; params?: unknown[] }> = [];

  const workerFakePool = {
    query: async (sql: string, params?: unknown[]) => {
      recordedQueries.push({ sql, params });
      if (sql.includes("FROM email_jobs j")) {
        const jobId = params?.[0];
        if (jobId === jobTamperedId) {
          return {
            rows: [
              {
                id: jobTamperedId,
                campaign_id: "c1",
                user_id: guestId,
                sender_id: guestSenderId,
                recipient: "victim@example.com",
                subject: "Tampered",
                body: "Body",
                status: "scheduled",
                user_role: "guest",
                user_expires_at: new Date(Date.now() + 600_000),
                user_cleanup_state: "active",
                sender_email: "attacker@gmail.com",
                sender_name: "Attacker",
                sender_hourly_limit: 50,
                sending_mode: "smtp", // tampered!
                oauth_refresh_token_enc: null,
                campaign_hourly_limit: 25,
              },
            ],
            rowCount: 1,
          };
        }
        if (jobId === jobExpiredId) {
          return {
            rows: [
              {
                id: jobExpiredId,
                campaign_id: "c1",
                user_id: guestId,
                sender_id: guestSenderId,
                recipient: "late@example.com",
                subject: "Expired",
                body: "Body",
                status: "scheduled",
                user_role: "guest",
                user_expires_at: new Date(Date.now() - 10_000),
                user_cleanup_state: "expiring",
                sender_email: "demo-sender@sandbox.relayops.local",
                sender_name: "Sandbox",
                sender_hourly_limit: 25,
                sending_mode: "sandbox_capture",
                oauth_refresh_token_enc: null,
                campaign_hourly_limit: 25,
              },
            ],
            rowCount: 1,
          };
        }
        if (jobId === jobSandboxId) {
          return {
            rows: [
              {
                id: jobSandboxId,
                campaign_id: "c1",
                user_id: guestId,
                sender_id: guestSenderId,
                recipient: "lead@example.com",
                subject: "Sandbox OK",
                body: "Captured cleanly",
                status: "scheduled",
                user_role: "guest",
                user_expires_at: new Date(Date.now() + 600_000),
                user_cleanup_state: "active",
                sender_email: "demo-sender@sandbox.relayops.local",
                sender_name: "Sandbox",
                sender_hourly_limit: 25,
                sending_mode: "sandbox_capture",
                oauth_refresh_token_enc: null,
                campaign_hourly_limit: 25,
              },
            ],
            rowCount: 1,
          };
        }
        if (jobId === jobOAuthExpiredId) {
          return {
            rows: [
              {
                id: jobOAuthExpiredId,
                campaign_id: "c2",
                user_id: devId,
                sender_id: devSenderId,
                recipient: "client@example.com",
                subject: "OAuth Test",
                body: "Body",
                status: "scheduled",
                user_role: "developer",
                user_expires_at: null,
                user_cleanup_state: "active",
                sender_email: "dev@example.com",
                sender_name: "Dev",
                sender_hourly_limit: 50,
                sending_mode: "gmail_oauth",
                oauth_refresh_token_enc: "encrypted-placeholder",
                campaign_hourly_limit: 50,
              },
            ],
            rowCount: 1,
          };
        }
      }
      if (sql.includes("SELECT cleanup_state, expires_at FROM users")) {
        return {
          rows: [
            {
              cleanup_state: "active",
              expires_at: new Date(Date.now() + 600_000),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [{ id: "ok" }], rowCount: 1 };
    },
  } as unknown as Pool;

  const fakeRedis = createFakeRedis();
  const processor = createEmailJobProcessor({
    pool: workerFakePool,
    redis: fakeRedis as unknown as Pick<Redis, "eval" | "set" | "incr">,
    sendEmail: async () => {
      externalSendCalled = true;
      return { messageId: "smtp-1", previewUrl: null };
    },
    sendViaGmailOAuth: async () => {
      throw new GmailTokenExpiredError("invalid_grant");
    },
  });

  // Tampered guest job must NEVER invoke external SMTP/Gmail and must mark failed
  await processor({
    data: { emailJobId: jobTamperedId },
    attemptsMade: 0,
    opts: { attempts: 5 },
    moveToDelayed: async () => {},
  });
  assert.equal(externalSendCalled, false);
  assert.ok(
    recordedQueries.some((q) =>
      q.sql.includes("Blocked external delivery for guest tenant"),
    ),
  );

  // Expired guest job must abort cleanly as cancelled
  await processor({
    data: { emailJobId: jobExpiredId },
    attemptsMade: 0,
    opts: { attempts: 5 },
    moveToDelayed: async () => {},
  });
  assert.ok(
    recordedQueries.some(
      (q) =>
        q.sql.includes("SET status = 'cancelled'") &&
        q.params?.[0] === jobExpiredId,
    ),
  );

  // Active sandbox guest job inserts into sandbox_messages and marks sent
  await processor({
    data: { emailJobId: jobSandboxId },
    attemptsMade: 0,
    opts: { attempts: 5 },
    moveToDelayed: async () => {},
  });
  assert.equal(externalSendCalled, false);
  assert.ok(
    recordedQueries.some((q) => q.sql.includes("INSERT INTO sandbox_messages")),
  );

  // Expired Developer OAuth sets oauth_status = 'expired'
  await assert.rejects(
    processor({
      data: { emailJobId: jobOAuthExpiredId },
      attemptsMade: 0,
      opts: { attempts: 5 },
      moveToDelayed: async () => {},
    }),
    GmailTokenExpiredError,
  );
  assert.ok(
    recordedQueries.some(
      (q) =>
        q.sql.includes("UPDATE senders SET oauth_status = 'expired'") &&
        q.params?.[0] === devSenderId,
    ),
  );

  // 5. Two-Phase Cleanup Sweeper (Phase A skips 'active', Phase B scans Redis + purges)
  const removedJobs: string[] = [];
  await fakeRedis.set(`rate:demo:${guestSenderId}:12345`, "4");
  await fakeRedis.set(`guest:quota:${guestId}:plan`, "2");

  const reconcilePool = {
    connect: async () => ({
      query: async (sql: string) => {
        if (sql.includes("UPDATE users")) return { rows: [{ id: guestId }], rowCount: 1 };
        if (sql.includes("UPDATE email_jobs"))
          return { rows: [{ id: "j-wait" }, { id: "j-active" }], rowCount: 2 };
        if (sql.includes("DELETE FROM users")) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
      release: () => {},
    }),
    query: async (sql: string) => {
      if (sql.includes("cleanup_state = 'active'")) return { rows: [{ id: guestId }], rowCount: 1 };
      if (sql.includes("cleanup_state = 'expiring'")) return { rows: [{ id: guestId }], rowCount: 1 };
      if (sql.includes("SELECT id FROM senders")) return { rows: [{ id: guestSenderId }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const summary = await reconcileScheduledJobs({
    pool: reconcilePool,
    redis: fakeRedis as unknown as Pick<Redis, "scan" | "del">,
    getJob: async (id: string) => ({
      getState: async () => (id === "j-active" ? "active" : "delayed"),
      remove: async () => {
        removedJobs.push(id);
      },
    }),
  });
  assert.equal(summary.expiredGuestsCount, 1);
  assert.equal(summary.purgedGuestsCount, 1);
  assert.deepEqual(removedJobs, ["j-wait"]);
  assert.equal(fakeRedis.kv.has(`rate:demo:${guestSenderId}:12345`), false);
  assert.equal(fakeRedis.kv.has(`guest:quota:${guestId}:plan`), false);

  // 6. HTTP Route Isolation, Forged Header Blocking, and Guest Fallback AI Demo
  const httpFakePool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT id, role, cleanup_state, expires_at")) {
        if (params?.[0] === guestId) {
          return {
            rows: [
              {
                id: guestId,
                role: "guest",
                cleanup_state: "active",
                expires_at: new Date(Date.now() + 3600_000),
              },
            ],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id, role FROM users")) {
        if (params?.[0] === devId) {
          return { rows: [{ id: devId, role: "developer" }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM senders") && sql.includes("sandbox_capture")) {
        return {
          rows: [{ id: guestSenderId, user_id: guestId, sending_mode: "sandbox_capture" }],
          rowCount: 1,
        };
      }
      if (sql.includes("SELECT email FROM senders")) {
        return { rows: [{ email: "demo-sender@sandbox.relayops.local" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO agent_runs")) {
        return {
          rows: [
            {
              id: crypto.randomUUID(),
              user_id: params?.[0],
              run_type: sql.includes("'reply_triage'")
                ? "reply_triage"
                : "prompt_to_campaign",
              prompt: params?.[1],
              model: "demo-fallback:cached-v1",
              status: sql.includes("'reply_triage'")
                ? "completed"
                : "pending_approval",
              tool_trace: "[]",
              draft_payload: params?.[2] ?? params?.[3] ?? "{}",
              input_tokens: 0,
              output_tokens: 0,
              estimated_cost_usd: 0,
              campaign_id: null,
              error: null,
              created_at: new Date(),
              updated_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Pool;

  const app = createApp({
    pool: httpFakePool,
    redis: fakeRedis as unknown as Parameters<typeof createApp>[0]["redis"],
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Public guest config
    const cfgRes = await fetch(`${baseUrl}/api/guest/config`);
    assert.equal(cfgRes.status, 200);

    // Unauthenticated developer route denied
    const unauthRes = await fetch(`${baseUrl}/api/campaigns`, {
      headers: { "x-user-id": devId },
    });
    assert.equal(unauthRes.status, 401);

    // Guest calling developer-only Slack endpoint gets 403 even with forged x-user-id
    const guestForbiddenRes = await fetch(`${baseUrl}/api/integrations/slack`, {
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestToken)}`,
        "x-user-id": devId,
      },
    });
    assert.equal(guestForbiddenRes.status, 403);

    // Guest calling /api/users/sync gets 403
    const guestSyncRes = await fetch(`${baseUrl}/api/users/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestToken)}`,
      },
      body: JSON.stringify({ email: "spoof@example.com" }),
    });
    assert.equal(guestSyncRes.status, 403);

    // Guest submitting > 25 recipients blocked
    const overCapRes = await fetch(`${baseUrl}/api/campaigns`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestToken)}`,
      },
      body: JSON.stringify({
        senderId: devSenderId,
        name: "Too Big",
        subject: "Hi",
        body: "Body",
        recipients: Array.from({ length: 26 }, (_, i) => `u${i}@example.com`),
        startAt: new Date().toISOString(),
        delayMs: 1000,
        hourlyLimit: 10,
      }),
    });
    assert.equal(overCapRes.status, 400);

    // Guest AI triage hits fallback cleanly when guest session quota reaches 5
    await fakeRedis.set(`guest:quota:${guestId}:triage`, "5");
    const triageRes = await fetch(`${baseUrl}/api/agent/triage-reply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestToken)}`,
      },
      body: JSON.stringify({
        replyText: "Please unsubscribe me from your list.",
      }),
    });
    assert.equal(triageRes.status, 200);
    const triageJson = (await triageRes.json()) as {
      isFallbackDemo?: boolean;
      fallbackReason?: string;
      result?: { label: string; recommendedAction: string };
    };
    assert.equal(triageJson.isFallbackDemo, true);
    assert.equal(
      triageJson.fallbackReason,
      "Live demo AI quota reached — showing cached example",
    );
    assert.equal(triageJson.result?.label, "unsubscribe");
    assert.equal(triageJson.result?.recommendedAction, "suppress_permanently");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log("ALL SANDBOX GUARD & DUAL-MODE VERIFICATION CHECKS PASSED.");
  await closeEmailQueue().catch(() => {});
  process.exit(0);
}

runTests().catch((err) => {
  console.error("Sandbox verification failed:", err);
  process.exit(1);
});
