# ADR 003 — Docker Compose + Caddy Automatic TLS on EC2 with Helm/KEDA Migration Path

- **Status:** Accepted
- **Date:** December 2026
- **Scope:** `docker-compose.yml`, `docker-compose.prod.yml`, `Caddyfile`, `.github/workflows/deploy.yml`, `apps/api/Dockerfile`, `apps/web/Dockerfile`

---

## Context

For initial customer deployments and rapid Forward Deployed Engineer (FDE) onboarding on a single AWS EC2 instance, RelayOps needs HTTPS with zero-touch certificate renewal, isolated private database/broker networking, predictable multi-stage container builds, and an automated CI/CD deploy path—without spending days operating an EKS control plane before workload scale justifies it.

---

## Decision

We run **Docker Compose (`docker-compose.prod.yml`) + Caddy 2 (`caddy:2-alpine`)** on AWS EC2, deployed automatically on `push` to `main` via `.github/workflows/deploy.yml`:

- **Edge & Path Routing (`Caddyfile`):** Caddy terminates TLS automatically for `{$APP_DOMAIN}` (ports `80`/`443`, persisted in `caddy_data` and `caddy_config`) and routes:
  - `/api/auth/*` → `web:3000` (Auth.js Google OAuth callbacks)
  - `/api/*` → `api:4000`
  - `/admin/queues*` → `api:4000` (Bull Board, Basic Auth protected)
  - `/metrics` → `api:4000` (Prometheus, Basic Auth protected)
  - Fallback `/*` → `web:3000` (Next.js standalone server)
- **Network Isolation:** Only `caddy` exposes host ports `80` and `443`. `postgres`, `redis`, `api`, and `worker` communicate strictly over the internal Compose bridge network.
- **Immutable Images:** Both `apps/api/Dockerfile` and `apps/web/Dockerfile` produce multi-stage `node:20-alpine` images pushed to GHCR (`ghcr.io/abhi2004-dev/relayops-api:latest` and `relayops-web:latest`), sharing one API image across `api` (`node apps/api/dist/server.js`) and `worker` (`node apps/api/dist/worker.js`) with `stop_grace_period: 30s`.

---

## Concrete Migration Path to Kubernetes (Helm + KEDA)

Because RelayOps already separates stateless HTTP (`api`, `web`), stateless queue consumers (`worker`), and externalized state (`DATABASE_URL`, `REDIS_URL`), migrating to Kubernetes requires zero application code rewrites:

1. **Managed State Tier:** Replace the `postgres` and `redis` Compose services with AWS RDS for PostgreSQL and ElastiCache (or Redis Enterprise with AOF enabled), keeping `DATABASE_URL` and `REDIS_URL` injected via External Secrets / Kubernetes Secrets.
2. **Helm Chart Packaging:**
   - `web` `Deployment` + `Service` (`port: 3000`), fronted by an Ingress / Gateway API (`cert-manager` replacing Caddy ACME) preserving the `/api/auth/*` vs `/api/*` path split.
   - `api` `Deployment` + `Service` (`port: 4000`) with `/api/health` readiness/liveness probes (returns `200` when Postgres + Redis are up, `503` when degraded) and Prometheus scrape annotations targeting `/metrics`.
   - `worker` `Deployment` (`command: ["node", "apps/api/dist/worker.js"]`, `terminationGracePeriodSeconds: 30` matching `stop_grace_period: 30s`).
3. **KEDA Autoscaling on BullMQ Queue Depth:**
   - Add a KEDA `ScaledObject` with the `redis` / `prometheus` scaler watching `relayops_queue_jobs{state="waiting"}` (or Redis list/sorted-set depth on `bull:email-delivery:wait` and `bull:email-delivery:delayed`) to scale `worker` replicas horizontally from `1` to `N` during large campaign bursts while `HOURLY_RATE_LIMIT_LUA` continues enforcing per-sender quotas atomically across all worker pods.
4. **Revisit Triggers:** Move from single-EC2 Compose to Helm/KEDA when multi-AZ high availability, >100k emails/hour across dozens of senders, or isolated customer VPCs become contractual requirements.
