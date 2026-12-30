# RelayOps — 5-Minute Demo Script & Interview Cheat Sheet

---

## Part 1: Timestamped 5-Minute Live Demo Script (`0:00–5:00`)

### `0:00–0:45` — Live HTTPS Google Login & Telemetry Overview
- Open `https://relayops-app.duckdns.org/login` (served via Caddy automatic TLS).
- Point out the `/api/auth/*` → `web:3000` vs `/api/*` → `api:4000` split in `Caddyfile` and `trustHost: true` in `apps/web/src/auth.ts`.
- Click **Continue with Google**. On login, `syncUserWithApi` calls `POST /api/users/sync` to upsert `users` and ensure a default `senders` row exists.
- Land on **Overview / Emails**: highlight the top-right live health pill (`API · DB · Redis` from `GET /api/health`) and the 4 `tabular-nums` KPI cards (`Scheduled`, `Sent`, `Failed`, `Hourly Rate Usage`).

### `0:45–2:00` — Prompt-to-Campaign Agent, Tool Trace & Human Approval Gate
- Switch to **Campaign Agent** in the left sidebar.
- Click the example chip `"Pitch RelayOps to Indian Fintech CTOs"` and click **Use 5 sample test leads**, then click **Generate Draft Plan**.
- While generating, explain the 3-turn bounded tool loop (`llmRouter.ts`: Groq `openai/gpt-oss-120b` primary → Gemini `gemini-3.6-flash` fallback) and `200,000` daily token guardrail (`MAX_DAILY_AGENT_TOKENS`).
- Once generated in the **Human Approval Review Panel**, open **Agent Tool Trace (3 calls)** (`define_icp_and_strategy`, `validate_and_normalize_leads`, `preview_schedule_capacity`) showing real duration in ms and live Redis capacity forecast (`0 spillover`).
- Emphasize: **no emails are queued yet** (`agent_runs.status = 'pending_approval'`). Edit the subject slightly and click **Approve & Schedule** (`POST /api/agent/runs/:id/approve`) → toast confirms `5 emails queued`.

### `2:00–3:00` — Bull Board & Atomic Lua Hourly Spillover
- Open **Queue Monitor** (`/admin/queues`, protected by HTTP Basic Auth; returns `503` if `BULL_BOARD_PASS` is unset).
- Show the `email-delivery` queue transitions (`waiting` / `active` / `delayed` / `completed`).
- Explain how a 1,000-email burst with `hourlyLimit=25` sends 25 emails and atomically defers the remaining 975 into `delayed` for the next UTC hour via `HOURLY_RATE_LIMIT_LUA` + `job.moveToDelayed()` + `DelayedError` (`apps/api/src/worker.ts`), while firing a single Slack alert per hour window (`SET slack_notified:... NX EX 7200`).

### `3:00–4:00` — Live Chaos Restart Proof & Operational Kill-Switch
- In SSH on EC2 (`/opt/relayops`), run:
  ```bash
  docker compose -f docker-compose.prod.yml restart worker
  docker compose -f docker-compose.prod.yml restart redis
  ```
- Explain what happens under the hood:
  - `worker` runs `runSequentialShutdown` (`stop_grace_period: 30s`): stops the 60s sweeper → `await worker.close()` drains the active SMTP send → `closeMailer()` → closes Redis → closes Postgres.
  - Redis restarts with `appendonly yes --appendfsync everysec` preserving delayed/waiting sets (`975` pending, `0` lost).
  - If an active campaign ever needs an emergency stop, open **Campaigns** and click **Cancel Remaining** (`POST /api/campaigns/:id/cancel`), cancelling Postgres rows and removing pending BullMQ jobs.

### `4:00–5:00` — Reply Triage, CI Evals & Real Production Postmortem
- Switch to **Reply Triage**, click **Interested** or paste an ambiguous reply, and click **Classify Reply** (`POST /api/agent/triage-reply`). Highlight the structured `ReplyTriageResultSchema` output and the `< 0.75` confidence → `human_review` gate.
- Briefly show `.github/workflows/evals.yml` + `evals/replies.json` (30 cases gated at `EVAL_MIN_ACCURACY=0.85`) and `docs/postmortems/001-initial-production-rollout.md` (5 real incidents resolved with zero data loss).

---

## Part 2: Top 6 Tough FDE & Backend Interview Questions (Code-Grounded Answers)

### 1. Why doesn't RelayOps guarantee theoretical "exactly-once" email delivery, and how close do you get?
- **Answer:** Across an external non-transactional boundary like SMTP, true distributed two-phase commit doesn't exist. RelayOps achieves **idempotent enqueueing + at-least-once delivery with strict deduplication**.
  - Enqueue side: `POST /api/campaigns` commits `campaigns` and `email_jobs` in one Postgres transaction, then passes `jobId: email_job.id` to BullMQ (`emailQueue.ts`).
  - Execution side: `worker.ts` atomically claims the row with `UPDATE email_jobs SET status = 'processing', attempts = attempts + 1 WHERE id = $1 AND status = 'scheduled' RETURNING id`. If two workers ever receive the same job, `rowCount === 0` exits cleanly.
  - Failure window: Only a hard `SIGKILL` *after* SMTP `250 OK` and *before* `UPDATE email_jobs SET status = 'sent', message_id = ...` leaves `message_id IS NULL`; `reconcileScheduledJobs` resets that row after 90s to avoid silent loss. To minimize that window during deploys, we use sequential shutdown (`await worker.close()`) with `stop_grace_period: 30s`.

### 2. Why write an atomic Redis Lua script for the hourly rate limit instead of `GET` + `INCR` in TypeScript?
- **Answer:** Under `WORKER_CONCURRENCY=5`, five concurrent job handlers reading `GET rate:{senderId}:{YYYYMMDDHH}` and then calling `INCR` would race at the `limit - 1` boundary and overshoot the sender's hourly cap.
  - `HOURLY_RATE_LIMIT_LUA` (`apps/api/src/queue/rateLimiter.ts`) runs atomically inside Redis's single-threaded event loop: if `current >= limit`, it returns `{0, current}` **without incrementing**; otherwise it increments and sets `EXPIRE key 7200` on `newCount == 1`.
  - Equally important: if `sendEmail()` throws an SMTP error, `worker.ts` invokes `REFUND_HOURLY_LIMIT_LUA` (`refundHourlyLimit`) best-effort so retry storms never burn the sender's hourly quota (a real bug we caught in Incident #3).

### 3. Why did BullMQ crash on boot with `maxRetriesPerRequest must be null`, and why keep two separate Redis connections in `worker.ts`?
- **Answer:** First, `createRedisClient()` originally used `options.maxRetriesPerRequest ?? 1`, which coerced explicit `null` to `1` (`null ?? 1 === 1`), violating BullMQ's requirement for blocking commands (`BZPOPMIN` / `BRPOPLPUSH`). We added `createBullMQConnection()` (`maxRetriesPerRequest: null, enableReadyCheck: false`).
  - Second, we deliberately keep `rateLimitRedis` as a **separate** non-blocking `IORedis` instance (`maxRetriesPerRequest: 1`) so BullMQ's long-lived blocking commands on `workerConnection` never stall fast non-blocking `EVAL` / `SET NX` / `INCR` commands.

### 4. Why did a mid-batch `docker compose restart worker` drop 1 out of 10 jobs originally, and how did you fix it permanently?
- **Answer:** Three compounding issues (`docs/postmortems/001-initial-production-rollout.md`, Incident #5):
  1. `Promise.allSettled([worker.close(), closeEmailQueue(), closeMailer(), ...])` closed Redis, SMTP, and Postgres *in parallel* with `worker.close()`, failing the active in-flight job with `Connection is closed.`.
  2. `reconcileScheduledJobs()` only ran on boot with a 5-minute threshold, ignoring the fresh `processing` row.
  3. BullMQ left the interrupted `jobId` in its `failed` set, so `if (!existing)` skipped re-enqueueing it.
  - Fix: `runSequentialShutdown()` drains `worker.close()` → `closeMailer()` → `closeEmailQueue()` → Redis → Postgres under `stop_grace_period: 30s`; `reconcileScheduledJobs()` now runs every 60s with a 90s stale threshold and explicitly calls `await existing.remove()` when `existing.getState() === 'failed'` before re-enqueueing.

### 5. How do you prevent LLM hallucinations, cost blowups, and upstream `503` outages from breaking RelayOps?
- **Answer:**
  - **Blast radius:** `campaignAgent.ts` never calls `POST /api/campaigns` or `enqueueEmailJob`; it writes `pending_approval` into `agent_runs` and requires explicit operator approval (`POST /api/agent/runs/:id/approve`), caps agent leads at `MAX_AGENT_RECIPIENTS` (`50`), and enforces a 24-hour per-user `MAX_DAILY_AGENT_TOKENS` (`200,000`) budget returning HTTP `429`.
  - **Confidence gate:** `replyClassifier.ts` forces `recommendedAction = 'human_review'` whenever `confidence < 0.75`.
  - **Multi-provider failover:** After hitting real Gemini `503 UNAVAILABLE` spikes in CI (`docs/postmortems/002-gemini-eval-503-and-model-failover.md`), `llmRouter.ts` routes across `LLM_PROVIDER_ORDER` (`groq,gemini`), handles Groq reasoning models cleanly (`reasoning_format: "hidden"`), retries `429`/`5xx` with jittered backoff, and fails over automatically across providers.
  - **Regression gate:** `.github/workflows/evals.yml` runs the 30-case `evals/replies.json` suite on every `agent/**` or `evals/**` change and blocks if accuracy drops below `0.85`.

### 6. How do your `/metrics` endpoint and `/api/stats` work when `api` and `worker` run in separate containers?
- **Answer:** In-memory Prometheus counters inside `worker` wouldn't be visible on `api`'s `GET /metrics` scrape. Instead, `worker.ts` increments a shared persistent Redis counter (`INCR metrics:rate_limit_hits_total`) whenever the Lua limiter defers a job, and `apps/api/src/routes/metrics.ts` hydrates `prom-client` gauges live on each `/metrics` scrape from Postgres (`email_jobs`, `agent_runs`), Redis (`metrics:rate_limit_hits_total`), and BullMQ (`emailQueue.getJobCounts()`). Both `/metrics` and `/admin/queues` are protected by timing-safe HTTP Basic Auth (denying with `503` if `BULL_BOARD_PASS` is unset).
