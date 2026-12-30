import type { Metadata } from "next";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bot,
  Database,
  FileText,
  Gauge,
  GitBranch,
  Send,
  ShieldCheck,
} from "lucide-react";
import { ShowcaseGallery } from "@/components/ShowcaseGallery";
import { Badge } from "@/components/ui/Badge";

export const metadata: Metadata = {
  title: "RelayOps — Architecture, Benchmarks & Engineering Overview",
  description:
    "Crash-safe agentic email execution engine built with TypeScript, BullMQ, Redis AOF, PostgreSQL FTS, Groq/Gemini failover, and Prometheus observability.",
};

const TECH_STACK = [
  "TypeScript",
  "Node.js / Express",
  "Next.js",
  "PostgreSQL 16",
  "Redis 7 AOF",
  "BullMQ",
  "Groq + Gemini",
  "Docker + Caddy",
  "Prometheus",
  "GitHub Actions",
];

const BENCHMARKS = [
  {
    metric: "730 ms",
    title: "1,000-Email Burst Enqueue",
    detail: "~1,370 jobs/sec; 25 sent, 975 deferred, 0 failed, 0 duplicates",
  },
  {
    metric: "0 Lost",
    title: "Redis AOF Restart Proof",
    detail: "975/975 pending jobs preserved across live container restart",
  },
  {
    metric: "10 / 10",
    title: "Chaos Worker Restart",
    detail: "100% delivery, 0 duplicates through mid-batch SIGTERM",
  },
  {
    metric: "30 Cases · CI-Gated",
    title: "Reply Triage Eval Gate",
    detail: "Golden eval suite gated at >= 85% accuracy in GitHub Actions",
  },
];

const PILLARS = [
  {
    icon: Database,
    title: "Idempotent Scheduling & Crash Recovery",
    description:
      "Transactional Postgres writes paired with UPDATE ... WHERE status='scheduled' claiming, sequential graceful shutdown (stop_grace_period: 30s), and a 60s periodic reconciliation sweeper.",
  },
  {
    icon: Gauge,
    title: "Atomic Lua Hourly Rate Limiting",
    description:
      "Per-sender Redis Lua script (rate:{senderId}:{YYYYMMDDHH}) with DelayedError next-hour rollover and atomic quota refund on SMTP failure so retries never exhaust send limits.",
  },
  {
    icon: ShieldCheck,
    title: "Prompt-to-Campaign Agent & Approval Gate",
    description:
      "3 deterministic tools (ICP strategy, CSV lead validation, live Redis capacity forecast) locked behind mandatory human sign-off and agent_runs token/cost auditing.",
  },
  {
    icon: GitBranch,
    title: "Multi-Provider LLM Failover & CI Evals",
    description:
      "Automatic Groq <-> Gemini failover on 503/429 spikes plus a 30-case golden reply classifier eval running in GitHub Actions with < 75% confidence human-review gating.",
  },
  {
    icon: Bot,
    title: "Multi-Tenant Search & Operational Safety",
    description:
      "Google OAuth (Auth.js), Postgres generated tsvector GIN full-text search, campaign kill-switch (POST /api/campaigns/:id/cancel), and SET NX deduplicated Slack alerts.",
  },
  {
    icon: Activity,
    title: "Observability & Self-Hosted Infra",
    description:
      "Basic Auth protected Bull Board (/admin/queues), cross-process Prometheus /metrics, Caddy automatic TLS, and automated pg_dump backups on AWS EC2.",
  },
];

const INCIDENTS = [
  {
    num: "01",
    title: "BullMQ Worker Crash-Loop (maxRetriesPerRequest must be null)",
    summary:
      "Shared Redis helper coerced explicit null to 1; isolated blocking BullMQ connections via createBullMQConnection() while keeping a separate non-blocking client for Lua rate limits.",
  },
  {
    num: "02",
    title: "SMTP Auth Rate Limiting (403 Authentication was rate limited)",
    summary:
      "Placeholder credentials and per-email logins triggered auth bursts; switched to singleton pooled SMTP (pool: true, maxConnections: 1, rateLimit: 2) and recreated containers.",
  },
  {
    num: "03",
    title: "Retry Storm Exhausting Per-Sender Hourly Quota",
    summary:
      "Failed SMTP attempts burned the 50/hr Redis counter before delivery; added atomic REFUND_HOURLY_LIMIT_LUA on SMTP failure so retries never consume quota.",
  },
  {
    num: "04",
    title: "Stale Seeded Sender Address (501 Bad sender address syntax)",
    summary:
      "First-boot seed cached a placeholder address; added Zod email validation (rejecting < / >) and automatic boot-time sync from valid SMTP_USER.",
  },
  {
    num: "05",
    title: "Mid-Batch Chaos Restart Shutdown Race (9/10 -> 10/10)",
    summary:
      "Parallel teardown closed Redis/DB before worker.close() drained; enforced sequential drain under stop_grace_period: 30s plus a 60s sweeper cleaning failed BullMQ jobIds.",
  },
];

const GITHUB_BASE = "https://github.com/abhi2004-dev/RelayOps";

const DOC_LINKS = [
  {
    label: "ADR 001 — BullMQ + Redis AOF over Cron / SQS",
    href: `${GITHUB_BASE}/blob/main/docs/adr/001-bullmq-redis-aof-over-cron.md`,
  },
  {
    label: "ADR 002 — Postgres Generated tsvector + GIN over Elasticsearch",
    href: `${GITHUB_BASE}/blob/main/docs/adr/002-postgres-fts-over-elasticsearch.md`,
  },
  {
    label: "ADR 003 — Docker Compose + Caddy to Helm + KEDA Path",
    href: `${GITHUB_BASE}/blob/main/docs/adr/003-docker-compose-caddy-to-helm-path.md`,
  },
  {
    label: "ADR 004 — Human Approval Gate, LLM Failover & CI Evals",
    href: `${GITHUB_BASE}/blob/main/docs/adr/004-human-approval-gate-and-llm-failover.md`,
  },
  {
    label: "Production Operations Runbook",
    href: `${GITHUB_BASE}/blob/main/docs/runbooks/operations.md`,
  },
  {
    label: "Postmortem 001 — Initial EC2 Production Rollout (5 Incidents)",
    href: `${GITHUB_BASE}/blob/main/docs/postmortems/001-initial-production-rollout.md`,
  },
  {
    label: "Customer Deployment Case Study (FinScale India)",
    href: `${GITHUB_BASE}/blob/main/docs/case-study.md`,
  },
  {
    label: "5-Minute Demo Script & Interview Cheat Sheet",
    href: `${GITHUB_BASE}/blob/main/docs/demo-script.md`,
  },
];

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-950">
      {/* Sticky Minimal Top Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white">
        <div className="mx-auto flex h-14 max-w-[1120px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-900">
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-950">
              RelayOps
            </span>
            <Badge variant="neutral" className="font-mono text-[10px]">
              PROD
            </Badge>
          </div>

          <nav
            aria-label="Overview sections"
            className="hidden items-center gap-5 text-xs font-medium text-zinc-600 md:flex"
          >
            <a
              href="#architecture"
              className="transition-colors hover:text-zinc-950"
            >
              Architecture
            </a>
            <a
              href="#benchmarks"
              className="transition-colors hover:text-zinc-950"
            >
              Benchmarks
            </a>
            <a
              href="#screenshots"
              className="transition-colors hover:text-zinc-950"
            >
              Screenshots
            </a>
            <a
              href="#postmortems"
              className="transition-colors hover:text-zinc-950"
            >
              Postmortems
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <a
              href={GITHUB_BASE}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-950 transition-colors hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              GitHub
              <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </a>

            <Link
              href="/"
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Open App
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1120px] space-y-14 px-4 py-12 sm:px-6">
        {/* Compact Engineering Hero */}
        <section className="space-y-5">
          <p className="font-mono text-xs font-medium uppercase tracking-wider text-zinc-500">
            DISTRIBUTED EXECUTION &amp; AGENTIC AI PORTFOLIO PROJECT
          </p>

          <h1 className="max-w-3xl text-3xl font-semibold tracking-tight text-zinc-950 sm:text-4xl">
            RelayOps — Crash-Safe Agentic Email Execution Engine
          </h1>

          <p className="max-w-3xl text-sm leading-relaxed text-zinc-600 sm:text-base">
            RelayOps provides reliable, idempotent email campaign scheduling
            with atomic per-sender hourly rate limiting in Redis Lua and
            graceful crash recovery on AWS EC2. It pairs multi-provider LLM
            failover (Groq ↔ Gemini) with a mandatory human approval gate and
            CI-gated reply triage evals so no AI-drafted email ever leaves the
            system unreviewed.
          </p>

          <div className="flex flex-wrap gap-2 pt-1">
            {TECH_STACK.map((tech) => (
              <span
                key={tech}
                className="rounded-md border border-zinc-200 bg-white px-2.5 py-1 font-mono text-xs text-zinc-700"
              >
                {tech}
              </span>
            ))}
          </div>
        </section>

        {/* Verified Production Benchmarks */}
        <section id="benchmarks" className="scroll-mt-20 space-y-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-950">
              Verified Production Benchmarks
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Measured directly against the live AWS EC2 production stack and
              GitHub Actions eval runner.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {BENCHMARKS.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-zinc-200 bg-white p-5"
              >
                <p className="font-mono text-2xl font-semibold tabular-nums tracking-tight text-zinc-950">
                  {item.metric}
                </p>
                <h3 className="mt-2 text-xs font-semibold uppercase tracking-wider text-zinc-700">
                  {item.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
                  {item.detail}
                </p>
              </div>
            ))}
          </div>
        </section>

        {/* Core Engineering Pillars */}
        <section id="architecture" className="scroll-mt-20 space-y-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-950">
              Core Engineering Pillars
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Architectural guarantees across queue durability, LLM safety,
              multi-tenant search, and operations.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {PILLARS.map((pillar) => {
              const Icon = pillar.icon;
              return (
                <article
                  key={pillar.title}
                  className="rounded-xl border border-zinc-200 bg-white p-5"
                >
                  <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-800">
                    <Icon className="h-4 w-4" strokeWidth={1.75} />
                  </div>
                  <h3 className="mt-3.5 text-sm font-semibold text-zinc-950">
                    {pillar.title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-600">
                    {pillar.description}
                  </p>
                </article>
              );
            })}
          </div>
        </section>

        {/* Visual Product & Proof Gallery */}
        <section id="screenshots" className="scroll-mt-20 space-y-4">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-950">
              Visual Product &amp; Proof Gallery
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Click any screenshot to inspect terminal benchmark numbers, Bull
              Board queue states, and UI flows at full resolution.
            </p>
          </div>

          <ShowcaseGallery />
        </section>

        {/* Real Production Incidents & Engineering Docs */}
        <section id="postmortems" className="scroll-mt-20 space-y-6">
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-950">
              Real Production Incidents Debugged &amp; Engineering Docs
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Five rollout and chaos-testing failures isolated in production on
              EC2 and permanently hardened in code.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white lg:col-span-7">
              {INCIDENTS.map((inc) => (
                <div key={inc.num} className="flex gap-3.5 p-4">
                  <span className="mt-0.5 shrink-0 font-mono text-xs font-semibold tabular-nums text-zinc-400">
                    #{inc.num}
                  </span>
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-950">
                      {inc.title}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-600">
                      {inc.summary}
                    </p>
                  </div>
                </div>
              ))}
            </div>

            <aside className="rounded-xl border border-zinc-200 bg-white p-5 lg:col-span-5">
              <div className="flex items-center gap-2 border-b border-zinc-200 pb-3">
                <FileText className="h-4 w-4 text-zinc-700" strokeWidth={1.75} />
                <h3 className="text-sm font-semibold text-zinc-950">
                  Architecture &amp; Operations Docs
                </h3>
              </div>

              <ul className="mt-3 divide-y divide-zinc-100">
                {DOC_LINKS.map((doc) => (
                  <li key={doc.href}>
                    <a
                      href={doc.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-2 py-2.5 text-xs font-medium text-zinc-700 transition-colors hover:text-blue-600"
                    >
                      <span>{doc.label}</span>
                      <ArrowUpRight
                        className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                        strokeWidth={1.75}
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </aside>
          </div>
        </section>
      </main>

      <footer className="border-t border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-[1120px] flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-zinc-500 sm:px-6">
          <span>RelayOps — Crash-Safe Agentic Email Execution Engine</span>
          <div className="flex items-center gap-5">
            <Link href="/privacy" className="transition-colors hover:text-zinc-950">
              Privacy Policy
            </Link>
            <Link href="/login" className="transition-colors hover:text-zinc-950">
              Sign In
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
