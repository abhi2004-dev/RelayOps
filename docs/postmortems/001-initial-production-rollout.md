# Production Postmortem 001 — Initial AWS EC2 Rollout

- **Date:** December 6–7, 2026
- **Environment:** Production AWS EC2 (`docker-compose.prod.yml` + Caddy + Postgres 16 + Redis 7 + BullMQ)
- **Services Affected:** `worker` (email delivery pipeline), `redis` rate-limit keys, `postgres` `senders` seed state
- **Data Loss / Duplicate Sends:** None (all 45+ queued jobs were preserved in Postgres and reconciled without duplicate delivery)

---

## Executive Summary

During the initial production bring-up of RelayOps on AWS EC2, four cascading operational issues surfaced between worker startup, SMTP authentication, hourly rate-limit accounting, and first-boot database seeding. Every issue was isolated via container logs, `redis-cli` state inspection, and `psql` queries, mitigated in production without losing scheduled campaigns, and permanently hardened in code.

---

## Incident 1 — BullMQ Worker Crash-Loop (`maxRetriesPerRequest` must be `null`)

- **Symptom:** The `worker` container exited repeatedly on boot with `Error: BullMQ: Your redis options maxRetriesPerRequest must be null`, while `api`, `postgres`, and `redis` remained healthy. Meanwhile, 45 scheduled jobs accumulated safely in Postgres and Redis.
- **Root Cause:** BullMQ workers issue long-lived blocking Redis commands (`BZPOPMIN` / `BRPOPLPUSH`) and require an `ioredis` connection configured with `maxRetriesPerRequest: null`. The shared connection helper defaulted `maxRetriesPerRequest` via `options.maxRetriesPerRequest ?? 1`, silently overriding explicit `null` to `1`.
- **Resolution:** Added `createBullMQConnection()` (`maxRetriesPerRequest: null`, `enableReadyCheck: false`) for BullMQ `Queue` and `Worker` instances, keeping a separate non-blocking `ioredis` client (`maxRetriesPerRequest: 1`) for the Lua rate limiter and Slack `SET NX` dedupe keys.
- **What Worked Well:** Boot reconciliation (`reconcileScheduledJobs`) scanned all 45 `scheduled` rows in Postgres on worker recovery and ensured queue parity with zero data loss or duplicate sends.

---

## Incident 2 — SMTP Authentication Rate Limiting (`403 Authentication was rate limited`)

- **Symptom:** Once the worker stayed online, email deliveries failed with `Invalid login: 403 Authentication was rate limited`.
- **Root Cause:** Placeholder credentials (`<YOUR_ETHEREAL_USER>`) were still present in the production `.env` on EC2, and non-pooled per-email Nodemailer transports opened a fresh authenticated SMTP handshake on every job and retry burst.
- **Resolution:** Replaced `.env` credentials with real Ethereal SMTP credentials, recreated containers with `docker compose -f docker-compose.prod.yml up -d --force-recreate` so the updated `.env` took effect, and enabled Nodemailer connection pooling (`pool: true`, `maxConnections: 1`, `maxMessages: 100`, `rateDelta: 1000`, `rateLimit: 2`) with clean shutdown via `closeMailer()`.

---

## Incident 3 — Retry Storm Exhausting Per-Sender Hourly Quota

- **Symptom:** After fixing SMTP credentials, freshly enqueued jobs sat in BullMQ `delayed` state (55 jobs queued, 0 active, 0 failed) even though the worker was healthy and idle.
- **Root Cause:** Inspecting Redis (`KEYS rate:*` and `GET rate:{senderId}:2026120706`) revealed the UTC hourly counter had reached `50`. The earlier failed SMTP retry storm had incremented the atomic Lua rate-limit counter *before* `sendEmail()` executed, hitting the `50/hr` ceiling and causing the limiter to legitimately defer remaining jobs via `moveToDelayed()` to the next UTC hour window.
- **Resolution:** Cleared the stale test counter key in Redis (`DEL rate:{senderId}:2026120706`) to confirm live delivery, then added an atomic Lua `refundHourlyLimit(redis, senderId, windowKey)` helper invoked best-effort whenever `sendEmail()` throws (or a DB claim race is lost) so failed retries never consume hourly send quota.

---

## Incident 4 — Stale Seeded Sender Address (`501 Error: Bad sender address syntax`)

- **Symptom:** SMTP authentication succeeded, but `MAIL FROM` failed with `501 Error: Bad sender address syntax`.
- **Root Cause:** Idempotent first-boot seeding had persisted `<YOUR_ETHEREAL_USER>` into the Postgres `senders` table before `.env` was corrected. Subsequent container restarts skipped seeding because a row already existed in `senders`.
- **Resolution:** Updated the `senders` row directly via `psql` to restore production delivery immediately, then added boot-time validation (`isValidSenderEmail`, rejecting `<` / `>`) and automatic placeholder-to-`SMTP_USER` synchronization in `seedDefaults()` inside `runMigrations()`.

---

## Incident 5 — Chaos Restart Mid-Flight Job Loss (9/10 Delivery) & Shutdown Race

- **Detection:** Found intentionally during a mid-batch `docker compose restart worker` chaos test: 9/10 emails were sent cleanly, while 1 active in-flight job failed with `Connection is closed.` and stayed stranded.
- **Root Cause:**
  1. `worker.ts` tore down all dependencies in parallel via `Promise.allSettled([worker.close(), closeEmailQueue(), closeMailer(), rateLimitRedis.quit(), workerConnection.quit(), pool.end()])`, closing Redis, the SMTP pool, and Postgres *before* `worker.close()` finished draining the active job.
  2. `reconcileScheduledJobs()` only ran once on boot with a 5-minute stale-`processing` threshold, skipping the freshly interrupted row during the immediate restart.
  3. BullMQ retained the interrupted `jobId` in its `failed` set, so even after Postgres reset the row to `'scheduled'`, checking `if (!existing)` skipped re-enqueueing the `failed`-state job ID.
- **Resolution:**
  - Enforced strict sequential shutdown in `worker.ts` (`stopSweeper` → `await worker.close()` → `await closeMailer()` → `await closeEmailQueue()` → `workerConnection.quit()` → `rateLimitRedis.quit()` → `await pool.end()`) guarded by `isShuttingDown`, and added `stop_grace_period: 30s` in both `docker-compose.yml` and `docker-compose.prod.yml`.
  - Lowered the stale `'processing'` recovery threshold to `90 seconds` (`message_id IS NULL`) and scheduled `reconcileScheduledJobs()` on a `60_000ms` periodic interval with an overlap guard so hard `SIGKILL` crashes self-heal within ~2 minutes.
  - Updated `reconcileScheduledJobs()` to inspect `existing.getState()` and remove `'failed'` jobs before re-enqueueing so BullMQ never silently drops duplicate `jobId`s.

---

## 60-Second Interview Summary

- **How to explain the rollout:**
  - *Resilience under failure:* Even when the worker crash-looped, misconfigured credentials triggered retries, and quota hit `50/hr`, Postgres stayed the source of truth—no jobs were lost or double-sent, and boot reconciliation automatically healed queue state.
  - *Root-cause chain:* Fixing one layer unmasked the next: (1) BullMQ blocking connection options → (2) stale `.env` + non-pooled SMTP auth bursts → (3) retry storm burning the atomic Redis hourly counter → (4) first-boot DB seed caching an invalid placeholder address.
- **Debugging commands used:**
  - `docker compose -f docker-compose.prod.yml logs -f worker` — spotted `maxRetriesPerRequest must be null`, `403 Authentication was rate limited`, and `501 Bad sender address syntax`.
  - `docker compose -f docker-compose.prod.yml exec redis redis-cli KEYS 'rate:*'` / `GET rate:<senderId>:<YYYYMMDDHH>` / `ZCARD bull:email-delivery:delayed` — confirmed all 55 jobs were intentionally delayed by the `50/hr` ceiling rather than stuck.
  - `docker compose -f docker-compose.prod.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT id, email FROM senders;"` — exposed the stale seeded sender address and verified live job transitions (`scheduled` → `processing` → `sent`).
- **Architectural safeguards added afterward:**
  - Dedicated `createBullMQConnection()` (`maxRetriesPerRequest: null`, `enableReadyCheck: false`) isolated from the non-blocking Redis client (`maxRetriesPerRequest: 1`) used for Lua rate limiting.
  - Pooled singleton Nodemailer transport (`pool: true`, `maxConnections: 1`, `rateLimit: 2`) closed gracefully on `SIGINT`/`SIGTERM`.
  - Atomic Lua `refundHourlyLimit` on delivery failure so retries do not burn hourly quota.
  - Boot-time email validation (`isValidSenderEmail`) and automatic sync of placeholder/`sender@relayops.local` rows when `SMTP_USER` is updated.
