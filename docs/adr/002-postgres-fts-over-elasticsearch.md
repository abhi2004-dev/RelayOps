# ADR 002 — Postgres Generated `tsvector` + GIN Index over Elasticsearch

- **Status:** Accepted
- **Date:** December 2026
- **Scope:** `apps/api/src/db/migrate.ts`, `apps/api/src/routes/emails.ts`

---

## Context

The RelayOps dashboard (`GET /api/emails?status=...&q=...`) must filter and search email delivery records across `recipient`, `subject`, and `body` alongside status tabs (`scheduled`, `processing`, `sent`, `failed`, `cancelled`). We evaluated running a dedicated Elasticsearch / OpenSearch cluster versus using PostgreSQL full-text search (FTS) inside our existing `postgres:16-alpine` instance.

---

## Decision

We chose **PostgreSQL 16 generated `tsvector` + GIN index combined with `ILIKE` substring fallback on `recipient`**.

In `apps/api/src/db/migrate.ts` (`001_init`), `email_jobs` defines:

```sql
search_vector tsvector GENERATED ALWAYS AS (
  to_tsvector(
    'english',
    coalesce(recipient, '') || ' ' || coalesce(subject, '') || ' ' || coalesce(body, '')
  )
) STORED
```

Indexed via `CREATE INDEX IF NOT EXISTS idx_email_jobs_search ON email_jobs USING GIN (search_vector);` and queried in `apps/api/src/routes/emails.ts`:

```sql
(search_vector @@ plainto_tsquery('english', $n) OR recipient ILIKE $m ESCAPE '\')
```

---

## Rationale

1. **Single-node EC2 RAM budget:** Elasticsearch JVM heap + Lucene overhead typically consumes 1–2 GB+ RAM even at idle. On a single EC2 instance hosting Caddy, Next.js, Express API, BullMQ Worker, Postgres, and Redis, avoiding a separate search engine preserves memory headroom for Node.js and Redis AOF buffers.
2. **Zero synchronization lag & transactional consistency:** Because `search_vector` is a `STORED` generated column on `email_jobs`, newly created campaigns and updated statuses are immediately searchable on `COMMIT` with zero CDC/Outbox pipeline or eventual-consistency drift.
3. **Partial email matching:** Standard English `tsvector` stemming treats email addresses as single tokens; pairing `plainto_tsquery('english', $q)` with `recipient ILIKE '%q%'` ensures partial domain or username searches (e.g., `finpay` or `@acme`) match reliably.

---

## Consequences & Revisit Triggers

- **Write amplification:** Updating `email_jobs` rows does not recompute `search_vector` unless `recipient`, `subject`, or `body` changes (and those three columns are immutable after creation), keeping status transition writes (`scheduled` → `processing` → `sent`) fast.
- **Concrete scale triggers to revisit:**
  1. `email_jobs` exceeds **5M–10M rows** on a single primary node and GIN index maintenance or `ILIKE '%...%'` sequential fallback latency exceeds `250ms` p95.
  2. Multi-language stemming, typo-tolerance (fuzzy Levenshtein across `subject`/`body`), or analytical aggregations across billions of historical events are required—at which point we can introduce `pg_trgm` GIN indexes for `recipient` first, and offload cold archives to OpenSearch/ClickHouse later.
