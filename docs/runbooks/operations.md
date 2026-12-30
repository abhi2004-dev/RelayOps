# RelayOps Production Operations Runbook

- **Deployment Path on EC2:** `/opt/relayops`
- **Compose File:** `/opt/relayops/docker-compose.prod.yml`
- **Live Domain:** `https://relayops-app.duckdns.org` (or `$APP_DOMAIN`)

---

## 1. Container Health & Status Checks

```bash
cd /opt/relayops

# Check running containers and Postgres/Redis healthchecks
docker compose -f docker-compose.prod.yml ps

# Verify API, Postgres (SELECT 1), and Redis (PING) end-to-end over HTTPS
curl -fsS "https://${APP_DOMAIN}/api/health" | jq .
```

Expected HTTP `200` payload:

```json
{
  "service": "relayops-api",
  "status": "ok",
  "db": "up",
  "redis": "up",
  "timestamp": "2026-12-30T05:00:00.000Z"
}
```

> HTTP `503` indicates either `db` or `redis` is `"down"`.

---

## 2. Pino Structured Log Filtering

All `api` and `worker` logs are emitted as JSON via `pino`:

```bash
# Tail live worker logs
docker compose -f docker-compose.prod.yml logs -f --tail=100 worker

# Filter worker errors (level >= 50) or warnings (level >= 40) with jq
docker compose -f docker-compose.prod.yml logs --tail=500 worker \
  | grep -E '^\{' \
  | jq -c 'select(.level >= 40)'

# Filter API logs for LLM failover warnings or rate limits
docker compose -f docker-compose.prod.yml logs --tail=500 api \
  | grep -E '^\{' \
  | jq -c 'select(.msg | test("fail|retry|rate|Error"; "i"))'
```

---

## 3. Prometheus `/metrics` & Bull Board `/admin/queues` Inspection

Both `/metrics` and `/admin/queues` require HTTP Basic Auth (`BULL_BOARD_USER` / `BULL_BOARD_PASS` from `.env`; returns HTTP `503` if `BULL_BOARD_PASS` is unset):

```bash
# Load admin credentials from /opt/relayops/.env
set -a && source /opt/relayops/.env && set +a

# Scrape RelayOps custom Prometheus metrics
curl -fsS -u "${BULL_BOARD_USER}:${BULL_BOARD_PASS}" \
  "https://${APP_DOMAIN}/metrics" | grep "^relayops_"

# Check Bull Board availability (HTTP 200)
curl -fsSI -u "${BULL_BOARD_USER}:${BULL_BOARD_PASS}" \
  "https://${APP_DOMAIN}/admin/queues"
```

Key exported Prometheus metrics (`apps/api/src/routes/metrics.ts`):
- `relayops_email_jobs_total{status="scheduled|processing|sent|failed|cancelled"}`
- `relayops_queue_jobs{state="waiting|active|delayed|completed|failed"}`
- `relayops_rate_limit_hits_total` (cross-process counter incremented by `worker` in Redis)
- `relayops_agent_runs_total{run_type,status}`
- `relayops_agent_tokens_total`
- `relayops_agent_cost_usd_total`

---

## 4. Redis Queue Depth & Per-Sender Rate-Limit Inspection

```bash
# BullMQ email-delivery queue depths
docker compose -f docker-compose.prod.yml exec redis redis-cli LLEN bull:email-delivery:wait
docker compose -f docker-compose.prod.yml exec redis redis-cli LLEN bull:email-delivery:active
docker compose -f docker-compose.prod.yml exec redis redis-cli ZCARD bull:email-delivery:delayed
docker compose -f docker-compose.prod.yml exec redis redis-cli ZCARD bull:email-delivery:failed
docker compose -f docker-compose.prod.yml exec redis redis-cli ZCARD bull:email-delivery:completed

# Inspect active per-sender UTC hourly quota keys (rate:{senderId}:{YYYYMMDDHH})
docker compose -f docker-compose.prod.yml exec redis redis-cli KEYS 'rate:*'
docker compose -f docker-compose.prod.yml exec redis redis-cli GET "rate:<SENDER_UUID>:<YYYYMMDDHH>"

# Inspect cross-process rate-limit deferrals & Slack notification dedupe keys
docker compose -f docker-compose.prod.yml exec redis redis-cli GET metrics:rate_limit_hits_total
docker compose -f docker-compose.prod.yml exec redis redis-cli KEYS 'slack_notified:*'
```

---

## 5. Operational Kill-Switch — Cancel an Active Campaign

To immediately halt an outbound campaign (marks remaining `'scheduled'` `email_jobs` and the campaign `'cancelled'`, and removes pending/delayed jobs from BullMQ):

```bash
# List active campaigns and IDs
curl -fsS "https://${APP_DOMAIN}/api/campaigns" | jq '.campaigns[] | {id, name, status, counts}'

# Cancel all remaining scheduled jobs for a campaign
curl -fsS -X POST "https://${APP_DOMAIN}/api/campaigns/<CAMPAIGN_UUID>/cancel" | jq .
```

You can also click **Cancel Remaining** → **Confirm Cancel** directly in the **Campaigns** tab of the web dashboard.

---

## 6. Postgres Inspection, Backup & Restore

### Inspect Live Database State

```bash
# Check configured senders and email job status distribution
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U postgres -d relayops -c "SELECT id, email, hourly_limit FROM senders;"

docker compose -f docker-compose.prod.yml exec postgres \
  psql -U postgres -d relayops -c "SELECT status, COUNT(*) FROM email_jobs GROUP BY status ORDER BY status;"

# Inspect recent AI agent runs and token spend
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U postgres -d relayops -c "SELECT id, run_type, model, status, input_tokens + output_tokens AS tokens, estimated_cost_usd FROM agent_runs ORDER BY created_at DESC LIMIT 10;"
```

### Automated Backup (`scripts/backup-db.sh`)

```bash
# Run on-demand backup (writes /opt/relayops/backups/relayops_YYYYMMDD_HHMMSS.sql.gz and prunes >7 days)
chmod +x /opt/relayops/scripts/backup-db.sh
/opt/relayops/scripts/backup-db.sh

# Example nightly cron entry (02:00 UTC)
# 0 2 * * * /opt/relayops/scripts/backup-db.sh >> /var/log/relayops-backup.log 2>&1
```

### Restore from Backup

```bash
# 1. Stop API and worker writers before restoring
docker compose -f docker-compose.prod.yml stop api worker

# 2. Restore compressed dump into Postgres
gunzip -c /opt/relayops/backups/relayops_<TIMESTAMP>.sql.gz \
  | docker compose -f docker-compose.prod.yml exec -T postgres psql -U postgres -d relayops

# 3. Start API and worker (worker boot reconciliation automatically re-syncs BullMQ)
docker compose -f docker-compose.prod.yml up -d api worker
```

---

## 7. Safe Secret Rotation (`--force-recreate`)

> **Important:** `docker compose restart` does **not** reload updated values from `.env`. Always recreate containers so `env_file: .env` changes take effect.

```bash
cd /opt/relayops

# 1. Update secrets in /opt/relayops/.env (e.g., SMTP_PASS, GROQ_API_KEY, GEMINI_API_KEY, BULL_BOARD_PASS)
nano .env

# 2. Recreate application containers cleanly (respects worker stop_grace_period: 30s)
docker compose -f docker-compose.prod.yml up -d --force-recreate api worker web caddy

# 3. Verify health
sleep 10
curl -fsS "https://${APP_DOMAIN}/api/health" | jq .
```
