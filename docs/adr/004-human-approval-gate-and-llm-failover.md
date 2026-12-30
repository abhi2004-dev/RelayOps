# ADR 004 — Mandatory Human Approval Gate, Multi-Provider LLM Failover & CI-Gated Golden Evals

- **Status:** Accepted
- **Date:** December 2026
- **Scope:** `apps/api/src/agent/`, `apps/api/src/routes/agent.ts`, `apps/api/src/db/migrate.ts` (`002_agent_runs`), `evals/replies.json`, `.github/workflows/evals.yml`

---

## Context

RelayOps adds two LLM-powered workflows:
1. **Prompt-to-Campaign Agent:** Turns a natural-language campaign brief + CSV lead list into ICP strategy, personalized copy, capacity forecast, and a scheduled email batch.
2. **Reply Triage Classifier:** Classifies inbound prospect replies (`interested`, `not_interested`, `out_of_office`, `unsubscribe`, `wrong_person`) into automated sequence actions.

In production B2B outreach, autonomous LLM actions carry two unacceptable risks:
- **Blast-radius risk:** An unreviewed hallucinated subject/body or misrouted recipient list sent directly to prospects damages sender domain reputation and violates opt-out rules.
- **Single-provider availability risk:** During CI eval runs, Gemini `gemini-3.5-flash-lite` suffered transient `503 UNAVAILABLE` high-demand spikes (`docs/postmortems/002-gemini-eval-503-and-model-failover.md`), halting evaluation pipelines when coupled to a single provider/model.

---

## Decision

1. **Mandatory Human Approval Gate (`agent_runs`):**
   - `POST /api/agent/plan` executes a bounded multi-turn tool loop (`maxTurns = 5`) across three deterministic local tools (`define_icp_and_strategy`, `validate_and_normalize_leads`, `preview_schedule_capacity`) and **never** inserts into `campaigns` or `email_jobs` or enqueues BullMQ jobs.
   - Instead, it validates the structured output against `AgentCampaignDraftSchema` (with 1 automatic repair retry + safe deterministic fallback) and persists the run in `agent_runs` with `status = 'pending_approval'`, `tool_trace`, `input_tokens`, `output_tokens`, and `estimated_cost_usd`.
   - Only an explicit human click on **Approve & Schedule** (`POST /api/agent/runs/:id/approve`, using `SELECT ... FOR UPDATE` inside a Postgres transaction) creates the campaign and enqueues BullMQ jobs.
2. **Hard Cost & Blast-Radius Guardrails:**
   - `MAX_AGENT_RECIPIENTS` (default `50`) caps agent-planned recipient lists (while manual/API `CreateCampaignSchema` supports up to `2,000`).
   - `MAX_DAILY_AGENT_TOKENS` (default `200,000`) queries 24-hour `SUM(input_tokens + output_tokens)` in `agent_runs` before calling any LLM and rejects excess requests with HTTP `429`.
   - Reply triage enforces a deterministic **Confidence Gate**: whenever `confidence < 0.75`, `recommendedAction` is forced to `'human_review'`.
3. **Multi-Provider LLM Failover Router (`llmRouter.ts`):**
   - Configured via `LLM_PROVIDER_ORDER` (default `'groq,gemini'`), skipping providers missing API keys and failing over automatically on `429`, `500`, `502`, `503`, `504`, or network timeouts.
   - **Groq** (`https://api.groq.com/openai/v1/chat/completions`, native `fetch`, `reasoning_format: "hidden"` on reasoning models `openai/gpt-oss-120b` / `openai/gpt-oss-20b` / `qwen/qwen3.8-27b`) handles primary planning and evals, failing over seamlessly to **Gemini** (`gemini-3.6-flash` → `gemini-3.8-flash` → lite fallback via `@google/genai`).
   - `agent_runs.model` stores `${provider}:${model}` (e.g., `groq:openai/gpt-oss-120b`) for full auditability.
4. **CI-Gated 30-Case Golden Eval Suite:**
   - `.github/workflows/evals.yml` runs `npm run eval:replies --workspace=apps/api` (Node 22) against `evals/replies.json` (30 B2B replies, 6 per class) whenever `apps/api/src/agent/**`, `evals/**`, or the workflow changes, failing CI if accuracy falls below `EVAL_MIN_ACCURACY` (default `0.85`) and always uploading `evals/latest-report.json`.

---

## Trade-offs

- **Human review latency vs. autonomy:** Requiring explicit approval adds one human click before sending, which is intentional for B2B outreach safety and aligns with FDE enterprise adoption.
- **Groq Free Tier pacing:** `runReplyEval.ts` inserts a `2200ms` inter-case pause when Groq free tier is primary (~70 seconds for 30 cases) to avoid `429` TPM bursts while keeping CI green.
