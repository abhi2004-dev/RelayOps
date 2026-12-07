# Production Postmortem 002 — Gemini CI Eval `503 UNAVAILABLE` & Multi-Model Failover

- **Date:** December 7, 2026
- **Environment:** GitHub Actions CI (`.github/workflows/evals.yml`) & `apps/api` AI Agent Layer
- **Services Affected:** Reply Triage Eval Runner (`runReplyEval.ts`), `replyClassifier.ts`, `campaignAgent.ts`
- **Production Impact:** Zero production outage; CI eval gate blocked on transient upstream `503 UNAVAILABLE` spike

---

## Executive Summary

During the Reply Triage golden evaluation CI run (`evals/replies.json`, 30 B2B cases), the runner aborted mid-suite after hitting a transient `503 UNAVAILABLE` spike on `gemini-3.5-flash-lite`, while CI logs also surfaced a Node.js 20 engine compatibility warning for `@google/genai`. Because LLM calls targeted a single hardcoded model without retry/backoff or model failover—and the eval loop did not isolate per-case exceptions—a single transient upstream spike failed the entire run before producing `evals/latest-report.json`.

We resolved this by switching the primary eval model to `gemini-3.6-flash`, introducing `callWithGeminiRetry()` with exponential backoff + jitter and ordered multi-model failover chains, hardening `runReplyEval.ts` to catch per-case failures and always emit the report artifact, removing deprecated `temperature` parameters, and upgrading CI to Node.js 22.

---

## Incident Breakdown

### 1. Upstream `503 UNAVAILABLE` & Single-Model Coupling
- **Symptom:** The `reply-triage-eval` GitHub Actions job failed mid-run when `gemini-3.5-flash-lite` returned `503 UNAVAILABLE`.
- **Root Cause:**
  1. Both `classifyReply()` and `planCampaignWithAgent()` invoked `generateContent()` against a single model (`gemini-3.5-flash-lite` / `gemini-3.6-flash`) with no retry/backoff on transient `429`/`5xx` capacity errors and no automatic failover to a secondary model.
  2. `runReplyEval.ts` awaited `classifyReply()` without a per-case `try/catch`, so one unrecovered error aborted the remaining cases and skipped writing `evals/latest-report.json`.
  3. Request configs also passed deprecated `temperature` parameters alongside structured JSON output.
- **Resolution:**
  - Created `apps/api/src/agent/geminiRetry.ts` exporting `callWithGeminiRetry<T>(fn, { models, maxAttemptsPerModel })`:
    - Deduplicates `models` while preserving priority order.
    - Detects retryable errors (`429`, `500`, `502`, `503`, `504`, or messages containing `UNAVAILABLE`, `RESOURCE_EXHAUSTED`, `high demand`, or `overloaded`) while failing fast on non-retryable `4xx` errors (`400`/`401`).
    - Retries each model up to `maxAttemptsPerModel` (default `2`) with `[1500ms, 3500ms] + 0–500ms` jitter and `pino` warning logs before failing over to the next model in the chain.
  - Updated `replyClassifier.ts` to use the ordered model chain `[GEMINI_EVAL_MODEL || 'gemini-3.6-flash', GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash', 'gemini-3.1-flash-lite']` and removed `temperature`.
  - Updated `campaignAgent.ts` (tool loop, JSON summary, and repair retry) to use `[GEMINI_MODEL || 'gemini-3.6-flash', GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash', 'gemini-3.5-flash-lite']` and removed `temperature`.
  - Hardened `apps/api/src/scripts/runReplyEval.ts` with a `500ms` inter-case pause and per-case error isolation so all 30 cases complete and `evals/latest-report.json` (including `errorCount` and `errors`) is always written before evaluating `EVAL_MIN_ACCURACY` (`0.85`).

### 2. Node.js 20 Engine Warning in Eval CI
- **Symptom:** CI setup emitted a Node engine warning from `@google/genai` under `node-version: "20"`.
- **Root Cause:** `.github/workflows/evals.yml` pinned `actions/setup-node@v4` to Node.js `20` while `@google/genai` targets Node.js `22+`.
- **Resolution:** Bumped `.github/workflows/evals.yml` to `node-version: "22"` and updated `.env.example` defaults (`GEMINI_MODEL=gemini-3.6-flash`, `GEMINI_EVAL_MODEL=gemini-3.6-flash`, `GEMINI_FALLBACK_MODEL=gemini-3.8-flash`).

---

## What Worked Well

- **Confidence Gate & Structured Output:** `ReplyTriageResultSchema` validation and the `< 0.75` `human_review` confidence gate remained deterministic and decoupled from model choice.
- **Artifact Upload (`if: always()`):** Keeping `if: always()` on the `actions/upload-artifact@v4` step ensures `evals/latest-report.json` is preserved for debugging even when accuracy drops below the `0.85` threshold.

---

## 60-Second Interview Summary

- **How to explain this incident:**
  - *Single-point-of-failure LLM calls:* Calling one small Flash-Lite model with zero retry or failover turned a brief `503 UNAVAILABLE` spike into a hard CI failure and aborted report generation.
  - *Defense in depth:* Added jittered exponential backoff (`1.5s`, `3.5s`) per model plus automatic ordered failover across model families (`gemini-3.6-flash` → `gemini-3.8-flash` → lite fallback), while isolating per-case eval errors so CI always produces a diagnostic report.
- **Key files & checks:**
  - `apps/api/src/agent/geminiRetry.ts` — `callWithGeminiRetry()` retry/failover engine and `isRetryableGeminiError()` classifier.
  - `apps/api/src/agent/replyClassifier.ts` & `campaignAgent.ts` — ordered fallback chains without deprecated `temperature` overrides.
  - `apps/api/src/scripts/runReplyEval.ts` & `.github/workflows/evals.yml` — `500ms` RPM pacing, per-case fault tolerance, Node 22 CI runtime, and `evals/latest-report.json` artifact output.
