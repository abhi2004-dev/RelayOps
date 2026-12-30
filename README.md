# RelayOps — Crash-Safe Agentic Email Execution Engine

[![Deploy RelayOps](https://github.com/abhi2004-dev/RelayOps/actions/workflows/deploy.yml/badge.svg)](https://github.com/abhi2004-dev/RelayOps/actions/workflows/deploy.yml)
[![Reply Triage Evals](https://github.com/abhi2004-dev/RelayOps/actions/workflows/evals.yml/badge.svg)](https://github.com/abhi2004-dev/RelayOps/actions/workflows/evals.yml)

**Live Production Control Plane:** [https://relayops-app.duckdns.org](https://relayops-app.duckdns.org)

RelayOps is a production-grade TypeScript monorepo (`npm` workspaces) for scheduling, rate-limiting, and auditing high-volume B2B email delivery—paired with a **human-gated AI Campaign Studio**, **multi-provider LLM failover router (Groq ↔ Gemini)**, and **CI-gated reply triage evals**.

![RelayOps Dashboard — Campaigns & Delivery Telemetry](docs/assets/dashboard-campaigns.png)

---

## Product Walkthrough

### Campaign Agent — Tool Trace & Human Approval Gate
Generates ICP strategy, validates leads, forecasts live Redis hourly capacity, and requires explicit human approval before queuing a single email.

![RelayOps Campaign Agent — Tool Trace and Human Approval Gate](docs/assets/campaign-agent-approval.png)

### Reply Triage Simulator
Classifies inbound prospect replies into structured sequence actions with an automatic `< 75%` confidence Human Review Gate.

![RelayOps Reply Triage Simulator](docs/assets/reply-triage.png)

---

## Architecture

```mermaid
flowchart LR
    User["Operator Browser"] -->|"HTTPS / TLS"| Caddy["Caddy 2 Reverse Proxy"]

    Caddy -->|"/api/auth/* & /*"| Web["Next.js 15 App + Auth.js (port 3000)"]
    Caddy -->|"/api/*, /admin/queues, /metrics"| Api["Express API + Bull Board + /metrics (port 4000)"]

    Web -->|"Google OAuth + User Sync"| Api
    Api -->|"Tx Insert + FTS + agent_runs"| Pg["PostgreSQL 16 (TSVector + GIN)"]
    Api -->|"Enqueue jobId + Queue Counts"| Redis["Redis 7 AOF (appendfsync everysec)"]
    Api -->|"3-Tool Plan & Reply Triage"| LLM["LLM Failover Router (Groq -> Gemini)"]

    Worker["BullMQ Worker (60s Reconcile + Sequential Shutdown)"] -->|"Pop Delayed/Waiting Jobs"| Redis
    Worker -->|"Atomic Lua Hourly Limiter & Refund"| Redis
    Worker -->|"Idempotent Claim & Status Updates"| Pg
    Worker -->|"Pooled SMTP (maxConnections=1, rateLimit=2)"| SMTP["SMTP / Ethereal"]
    Worker -->|"Once-per-Hour Rate Alert (SET NX)"| Slack["Slack Incoming Webhook"]

    Prom["Prometheus / Monitoring"] -->|"Basic Auth Scrape /metrics"| Api
```

### Key Engineering Guarantees

- **Transactional Scheduling + Enqueue Idempotency:** `POST /api/campaigns` inserts the `campaigns` row and up to `2,000` `email_jobs` rows in one Postgres transaction, then enqueues each job into BullMQ (`email-delivery`) using `jobId: email_job.id`.
- **Atomic Redis Lua Hourly Rate Limiting:** `HOURLY_RATE_LIMIT_LUA` (`rate:{senderId}:{YYYYMMDDHH}`) checks and increments quotas atomically. Overflow jobs reschedule cleanly to `nextHourStartMs + jitter` via `moveToDelayed()` + `DelayedError`; failed SMTP deliveries refund quota via `REFUND_HOURLY_LIMIT_LUA`.
- **Crash-Safe Worker & Self-Healing Sweeper:** Strict sequential teardown (`worker.close()` → `closeMailer()` → `emailQueue` → Redis → Postgres) with `stop_grace_period: 30s`, paired with a 60-second reconciliation sweeper (`reconcileScheduledJobs`) that resets stale `processing` rows (`> 90s`, `message_id IS NULL`) and removes stale `failed` BullMQ job IDs before re-enqueueing.
- **Human-Gated AI Agents & Multi-Provider Failover:** `llmRouter.ts` routes `campaignAgent.ts` (3-tool loop) and `replyClassifier.ts` across Groq (`openai/gpt-oss-120b`, `openai/gpt-oss-20b`) and Gemini (`gemini-3.6-flash`, `gemini-3.8-flash`) with automatic `429`/`5xx` failover. Campaign drafts always persist as `pending_approval` in `agent_runs` and never send without explicit human approval (`POST /api/agent/runs/:id/approve`).
- **Observability & Kill-Switch:** Cross-process Prometheus `/metrics` (`prom-client` + Redis `metrics:rate_limit_hits_total`), HTTP Basic Auth protected `/admin/queues` Bull Board, Postgres `tsvector` + GIN full-text search, and `POST /api/campaigns/:id/cancel`.

---

## Verified Production Benchmarks & Chaos Proofs

| Benchmark | Command / Scenario | Verified Result |
| --- | --- | --- |
| **1,000-Email Burst** | `npm run test:burst --workspace=apps/api` (`hourlyLimit=25`, `delayMs=200`) | **730 ms** enqueue latency (~1,370 jobs/sec); **25 Sent**, **975 Deferred/Scheduled**, **0 Failed**, **0 Duplicates** |
| **Redis AOF Restart Persistence** | `docker compose restart redis` (`appendfsync everysec`) | Before: `745 wait + 230 delayed = 975 pending (135 completed)` → After: `743 wait + 232 delayed = 975 pending (135 completed)` (**0 jobs lost**, worker reconnected and shifted 2 jobs within 3s) |
| **Mid-Batch Worker Chaos Restart** | `docker compose restart worker` | **10/10 Sent**, **0 Failed**, **0 Duplicates** (after sequential shutdown + 60s reconciliation sweeper) |
| **Reply Triage Golden Eval** | `npm run eval:replies --workspace=apps/api` (`evals/replies.json`, 30 cases) | `[ADD_CI_EVAL_SCORE]` |

![Bull Board Queue Monitor — 1,000-Email Burst & Delayed Spillover](docs/assets/bull-board-burst.png)

<details>
<summary>View Terminal &amp; CI Evidence</summary>

#### 1,000-Email Burst &amp; Redis AOF Restart Persistence (`0` Jobs Lost)
![1,000-Email Burst and Redis AOF Restart Proof](docs/assets/proof-burst-and-redis-aof.png)

#### Mid-Batch Worker Chaos Restart &amp; Prometheus `/metrics`
![Worker Chaos Restart and Prometheus Metrics Proof](docs/assets/proof-chaos-and-metrics.png)

#### GitHub Actions CI Reply Triage Eval Gate
![GitHub Actions Reply Triage Eval Green Run](docs/assets/ci-evals-green.png)

</details>

### Real Production Incidents & Postmortems

Every operational bug surfaced during initial AWS EC2 bring-up, chaos testing, and CI evals is documented in:
- **[5 Real Production Incidents (EC2 Rollout & Chaos Restart)](docs/postmortems/001-initial-production-rollout.md)** — BullMQ `maxRetriesPerRequest: null` crash-loop, `403` SMTP auth burst throttling, retry-storm quota exhaustion, stale seeded sender address, and mid-batch shutdown race.
- **[Gemini Eval `503 UNAVAILABLE` & Multi-Model Failover](docs/postmortems/002-gemini-eval-503-and-model-failover.md)** — transient upstream spike handling and Node 22 CI upgrade.

---

## Monorepo Layout

```text
RelayOps/
├── apps/
│   ├── api/                 # Express HTTP API, BullMQ worker, Lua limiter, LLM router, eval & burst scripts
│   └── web/                 # Next.js 15 App Router dashboard, Auth.js Google OAuth, enterprise UI primitives
├── packages/
│   └── shared/              # Shared Zod schemas & TypeScript contracts (@relayops/shared)
├── evals/
│   └── replies.json         # 30-case B2B reply triage golden eval dataset (6 per class)
├── scripts/
│   └── backup-db.sh         # Compressed pg_dump backup + 7-day retention cleanup
├── docs/
│   ├── adr/                 # Architecture Decision Records (001–004)
│   ├── postmortems/         # Real production & CI incident postmortems
│   ├── runbooks/            # Production operations runbook
│   ├── case-study.md        # FinScale India FDE deployment case study
│   └── demo-script.md       # 5-minute walkthrough & interview cheat sheet
├── Caddyfile                # Automatic TLS + path routing (/api/auth/* -> web, /api/* & /metrics -> api)
├── docker-compose.yml       # Local dev stack (postgres, redis, api, worker, web)
└── docker-compose.prod.yml  # EC2 production stack with GHCR images & Caddy
```

---

## Quickstart

### 1. Local Development (Docker Compose)

```bash
cp .env.example .env
# Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, NEXTAUTH_SECRET, BULL_BOARD_PASS, and GROQ_API_KEY / GEMINI_API_KEY

docker compose up --build
```

- **Web Dashboard:** `http://localhost:3000`
- **API Health:** `http://localhost:4000/api/health`
- **Bull Board (Basic Auth):** `http://localhost:4000/admin/queues`
- **Prometheus Metrics (Basic Auth):** `http://localhost:4000/metrics`

Run local workspace builds and checks without Docker:

```bash
npm install
npm run build
npm run typecheck
```

### 2. AWS EC2 Production Deployment

`.github/workflows/deploy.yml` builds and pushes `ghcr.io/abhi2004-dev/relayops-api:latest` and `ghcr.io/abhi2004-dev/relayops-web:latest` on every push to `main`, copies `docker-compose.prod.yml` and `Caddyfile` to `/opt/relayops`, pulls and recreates containers, and verifies `https://${APP_DOMAIN}/api/health`.

See [docs/runbooks/operations.md](docs/runbooks/operations.md) for day-2 health checks, backups, secret rotation, and campaign kill-switch procedures.

---

## Documentation Index

- **Architecture Decision Records (`docs/adr/`):**
  - [ADR 001 — BullMQ + Redis AOF + 60s Reconciliation over Cron / SQS](docs/adr/001-bullmq-redis-aof-over-cron.md)
  - [ADR 002 — Postgres Generated `tsvector` + GIN Index over Elasticsearch](docs/adr/002-postgres-fts-over-elasticsearch.md)
  - [ADR 003 — Docker Compose + Caddy to Kubernetes Helm + KEDA Migration Path](docs/adr/003-docker-compose-caddy-to-helm-path.md)
  - [ADR 004 — Mandatory Human Approval Gate, LLM Failover & CI-Gated Evals](docs/adr/004-human-approval-gate-and-llm-failover.md)
- **Operations & Rollout:**
  - [Production Operations Runbook](docs/runbooks/operations.md)
  - [Postmortem 001 — Initial EC2 Production Rollout (5 Incidents)](docs/postmortems/001-initial-production-rollout.md)
  - [Postmortem 002 — Gemini Eval `503` & Model Failover](docs/postmortems/002-gemini-eval-503-and-model-failover.md)
- **FDE & Demo Collateral:**
  - [Customer Case Study — FinScale India](docs/case-study.md)
  - [5-Minute Demo Script & Interview Cheat Sheet](docs/demo-script.md)

---

## Scaling Roadmap

1. **Horizontal Worker Autoscaling:** Package `api`, `web`, and `worker` in Helm and attach a KEDA `ScaledObject` scaling `worker` replicas on BullMQ `relayops_queue_jobs{state="waiting"}` depth while preserving atomic per-sender Lua quotas ([ADR 003](docs/adr/003-docker-compose-caddy-to-helm-path.md)).
2. **Managed State & Read Replicas:** Move Postgres to Multi-AZ RDS (routing `GET /api/emails` FTS queries to a read replica) and Redis to clustered/replicated AOF-backed memory.
3. **Webhook & Reply Ingestion Loop:** Connect inbound SMTP/ESP reply webhooks directly into `classifyReply()` (`replyClassifier.ts`) so high-confidence (`>= 0.75`) replies automatically pause sequences or suppress unsubscribes in `email_jobs`.
