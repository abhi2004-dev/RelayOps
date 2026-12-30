# ADR 001 — BullMQ Delayed Jobs + Redis AOF + 60s Reconciliation over Cron Polling or SQS

- **Status:** Accepted
- **Date:** December 2026
- **Scope:** `apps/api/src/queue/emailQueue.ts`, `apps/api/src/queue/rateLimiter.ts`, `apps/api/src/queue/reconcile.ts`, `apps/api/src/worker.ts`, `docker-compose.prod.yml`

---

## Context

RelayOps schedules staggered outbound email campaigns (`delay_ms` spacing between recipients) with strict per-sender UTC hourly quotas (`hourly_limit`) and needs to survive container restarts, Redis restarts, and mid-batch crashes without dropping jobs or double-sending emails.

We evaluated three scheduling architectures:
1. **Postgres cron polling:** A periodic `SELECT ... FOR UPDATE SKIP LOCKED` query every 5–30 seconds.
2. **Managed AWS SQS:** Standard or FIFO queues with `DelaySeconds` (capped at 15 minutes).
3. **BullMQ delayed jobs on Redis AOF + Postgres source-of-truth + 60s periodic reconciliation.**

---

## Decision

We chose **BullMQ (`email-delivery` queue) backed by Redis 7 AOF (`appendonly yes --appendfsync everysec`) paired with Postgres as the durable source of truth and a 60-second reconciliation sweeper (`reconcileScheduledJobs`)**.

- **Enqueue-level idempotency:** `POST /api/campaigns` and `POST /api/agent/runs/:id/approve` commit the `campaigns` and `email_jobs` rows in a single Postgres transaction (`insertCampaignAndJobsTx`), then enqueue each row into BullMQ with `jobId: row.id` and `delay: Math.max(0, scheduledAt - now)`.
- **Atomic rate limiting:** Each worker execution checks `HOURLY_RATE_LIMIT_LUA` (`rate:{senderId}:{YYYYMMDDHH}`) before claiming the DB row. Overflow jobs are rescheduled to `nextHourStartMs + jitter` via `job.moveToDelayed(targetTimestamp, token)` + `DelayedError` rather than failing or dropping. On SMTP errors, `REFUND_HOURLY_LIMIT_LUA` refunds the counter so retries do not burn quota.
- **Periodic + boot reconciliation:** `reconcileScheduledJobs` runs at worker boot and every `60_000ms` (with an overlap guard). It resets stale `'processing'` rows (`message_id IS NULL AND updated_at < NOW() - INTERVAL '90 seconds'`) back to `'scheduled'`, inspects `emailQueue.getJob(row.id)`, removes stale `'failed'` entries if present, and re-enqueues missing jobs.

---

## Alternatives Rejected

| Option | Why Rejected |
| --- | --- |
| **Cron polling Postgres** | Adds constant `SELECT` load on Postgres, introduces 5–30s scheduling jitter, and lacks native delayed-set promotion, rate-limiter pacing (`limiter: { max: 1, duration: MIN_DELAY_MS }`), and queue introspection (Bull Board). |
| **AWS SQS** | `DelaySeconds` maxes out at 900 seconds (15 minutes), which cannot natively hold jobs deferred to the next UTC hour (up to 3,600s+) without building a custom scheduler tier anyway; also increases external AWS IAM coupling on single-node deployments. |

---

## Trade-offs & Delivery Semantics

- **At-least-once delivery window:** RelayOps enforces **idempotent DB claim** via `UPDATE email_jobs SET status = 'processing', attempts = attempts + 1 WHERE id = $1 AND status = 'scheduled' RETURNING id`. Once claimed, another worker cannot re-claim that row. However, if the worker process suffers a hard `SIGKILL` **after** the remote SMTP server accepts `DATA` (`250 OK`) and **before** the subsequent `UPDATE email_jobs SET status = 'sent', message_id = ...` commits, `message_id` remains `NULL`. After 90 seconds, `reconcileScheduledJobs` will reset that row to `'scheduled'` and retry it—giving **at-least-once** delivery semantics rather than theoretical exactly-once across an external non-transactional SMTP boundary.
- **Mitigation:** Strict sequential shutdown (`runSequentialShutdown`: stop sweeper → `await worker.close()` → `await closeMailer()` → close BullMQ/Redis → `await pool.end()`) combined with `stop_grace_period: 30s` ensures planned deploys and restarts drain active SMTP sends and persist `message_id` before exit.
- **Redis AOF `everysec` trade-off:** Up to 1 second of un-flushed Redis state could be lost on a host power failure; because Postgres holds every `scheduled` row, `reconcileScheduledJobs` heals any Redis gap automatically within 60–90 seconds.

---

## Verification Evidence

- **1,000-Email Burst (`npm run test:burst`):** `730 ms` transactional Postgres insert + BullMQ enqueue; `hourlyLimit=25` enforced (`25 Sent`, `975 Deferred/Scheduled`, `0 Failed`, `0 Duplicates`).
- **Redis AOF Restart (`docker compose restart redis`):** `745 wait + 230 delayed = 975 pending (135 completed)` before restart → `743 wait + 232 delayed = 975 pending (135 completed)` after restart (`0` jobs lost, worker reconnected and shifted 2 jobs into `delayed` under Lua rate limiting within `3s`).
- **Mid-Batch Worker Restart (`docker compose restart worker`):** `10/10 Sent`, `0 Failed`, `0 Duplicates` after sequential shutdown and 60s sweeper fixes.
