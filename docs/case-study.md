# Customer Deployment Case Study — Deploying RelayOps for FinScale India

**Migrating Fragile Cron Outreach to Crash-Safe, AI-Assisted Execution**

---

## Customer Profile & Initial Pain Points

FinScale India (a B2B fintech infrastructure provider selling treasury and reconciliation APIs to mid-market CFOs and CTOs) ran outbound sales and partner onboarding sequences through an ad-hoc Node.js cron script polling PostgreSQL every 60 seconds. As campaign volume scaled past 1,000 leads per launch, three operational failures blocked growth:

1. **Duplicate & Dropped Sends on Deploys:** Restarting the worker mid-batch killed active SMTP connections mid-flight and left rows stuck in intermediate states, causing either dropped leads or duplicate follow-ups.
2. **SMTP Provider Throttling (`403` / `429`):** Bursting unpooled SMTP logins triggered provider authentication rate limits, and retry storms burned through sender hourly quotas.
3. **Zero Human Oversight on AI Copy:** Sales ops wanted natural-language campaign drafting and automated reply triage, but legal/compliance prohibited any LLM from emailing prospects autonomously without human approval and auditability.

---

## Solution Architecture Deployed

Within a single-tenant AWS EC2 production stack (`docker-compose.prod.yml` + Caddy automatic TLS), RelayOps replaced the cron poller with:

- **Transactional Scheduling (`POST /api/campaigns`):** Inserts the `campaigns` row and up to 2,000 staggered `email_jobs` rows in one Postgres `BEGIN ... COMMIT` transaction, then enqueues each job into BullMQ (`email-delivery`) using `jobId: email_job.id` for enqueue-level idempotency.
- **Atomic Redis Lua Rate Limiting (`HOURLY_RATE_LIMIT_LUA`):** Enforces per-sender UTC hour caps (`rate:{senderId}:{YYYYMMDDHH}`), deferring overflow cleanly to the next UTC hour via `moveToDelayed()` + `DelayedError` and refunding quota (`refundHourlyLimit`) on transient SMTP failures.
- **Crash-Safe Worker & Reconciliation:** Sequential graceful shutdown (`stop_grace_period: 30s`, `worker.close()` → `closeMailer()` → Redis → Postgres) paired with a 60-second reconciliation sweeper (`reconcileScheduledJobs`) that resets stale `'processing'` rows after 90 seconds and cleans up stale `'failed'` BullMQ job IDs.
- **Human-Gated AI Studio & Multi-Provider Failover:** `campaignAgent.ts` runs a 3-tool Gemini/Groq planning loop (`llmRouter.ts`, `groq` ↔ `gemini` failover) under `MAX_AGENT_RECIPIENTS=50` and `MAX_DAILY_AGENT_TOKENS=200000` guardrails, writing `pending_approval` drafts to `agent_runs` until approved by an operator. Reply triage enforces a `< 0.75` confidence gate routing ambiguous replies to `human_review`.

---

## Verified Production Benchmarks

All resilience and throughput benchmarks were verified directly against the live AWS EC2 deployment:

| Benchmark | Test Scenario | Verified Result |
| --- | --- | --- |
| **1,000-Email Burst** (`npm run test:burst`) | 1,000 recipients (`hourlyLimit=25`, `delayMs=200`) | **730 ms** enqueue latency (~1,370 jobs/sec); **25 Sent**, **975 Deferred/Scheduled**, **0 Failed**, **0 Duplicates** |
| **Redis AOF Restart Persistence** (`docker compose restart redis`) | Restart Redis mid-queue with `appendfsync everysec` | Before: `745 wait + 230 delayed = 975 pending (135 completed)` → After: `743 wait + 232 delayed = 975 pending (135 completed)` (**0 jobs lost**, worker reconnected and shifted 2 jobs within 3s) |
| **Mid-Batch Worker Chaos Restart** (`docker compose restart worker`) | Restart worker while actively delivering 10-email batch | **10/10 Sent**, **0 Failed**, **0 Duplicates** |
| **Reply Triage Golden Eval** (`evals/replies.json`) | 30 challenging B2B replies (6 per class) | `[ADD_CI_EVAL_SCORE]` |

---

## Operational Outcomes

- **Zero unplanned data loss across 5 real rollout incidents** (documented in [docs/postmortems/001-initial-production-rollout.md](postmortems/001-initial-production-rollout.md) and [docs/postmortems/002-gemini-eval-503-and-model-failover.md](postmortems/002-gemini-eval-503-and-model-failover.md)).
- **Instant operational control:** Operators can inspect queue depths in Bull Board (`/admin/queues`), scrape cross-process Prometheus metrics (`/metrics`), receive single-alert-per-window Slack notifications, and halt any live batch immediately via **Cancel Remaining** (`POST /api/campaigns/:id/cancel`).
- **Clear scale-out path:** Ready to migrate from single-EC2 Docker Compose to Kubernetes Helm + KEDA BullMQ queue-depth autoscaling (`docs/adr/003-docker-compose-caddy-to-helm-path.md`) without application rewrites.
