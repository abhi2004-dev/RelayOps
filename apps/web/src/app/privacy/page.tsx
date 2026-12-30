import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Lock, Send, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/Badge";

export const metadata: Metadata = {
  title: "Privacy Policy — RelayOps",
  description:
    "RelayOps Privacy Policy covering zero-login Guest Sandbox sessions, Cloudflare Turnstile bot protection, third-party AI processing, and restricted Developer Mode Google OAuth Limited Use compliance.",
};

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-950">
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white">
        <div className="mx-auto flex h-14 max-w-[820px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-zinc-50 text-zinc-900">
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-950">
              RelayOps
            </span>
            <Badge variant="neutral" className="font-mono text-[10px]">
              PRIVACY
            </Badge>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/about"
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 transition-colors hover:text-zinc-950"
            >
              <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
              Architecture &amp; Benchmarks
            </Link>
            <Link
              href="/login"
              className="inline-flex h-8 items-center rounded-lg bg-zinc-900 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              Open Demo
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[820px] px-4 py-10 sm:px-6">
        <article className="rounded-xl border border-zinc-200 bg-white p-6 sm:p-10">
          <div className="border-b border-zinc-200 pb-6">
            <p className="font-mono text-xs font-medium uppercase tracking-wider text-zinc-500">
              LEGAL &amp; DATA GOVERNANCE
            </p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl">
              Privacy Policy
            </h1>
            <p className="mt-2 font-mono text-xs text-zinc-500">
              Last Updated: December 30, 2026
            </p>
          </div>

          <div className="mt-8 space-y-8 text-sm leading-relaxed text-zinc-700">
            <section className="space-y-2.5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                1. Overview &amp; Contact
              </h2>
              <p>
                RelayOps (
                <a
                  href="https://relayops-app.duckdns.org"
                  className="font-mono text-xs text-blue-600 hover:underline"
                >
                  https://relayops-app.duckdns.org
                </a>
                ) is an independent portfolio software project demonstrating
                distributed email scheduling, Redis Lua rate limiting, and
                human-gated AI workflows. Questions or deletion requests can be
                sent directly to{" "}
                <a
                  href="mailto:abhisooryavamshi99@gmail.com"
                  className="font-mono text-xs text-blue-600 hover:underline"
                >
                  abhisooryavamshi99@gmail.com
                </a>
                .
              </p>
            </section>

            <section className="space-y-2.5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                2. Guest Demo Mode (Public Visitors)
              </h2>
              <ul className="list-disc space-y-2 pl-5">
                <li>
                  <strong className="font-medium text-zinc-950">
                    Zero Account Registration:
                  </strong>{" "}
                  No sign-up, personal email address, or Google OAuth
                  permissions are required or collected to evaluate RelayOps.
                </li>
                <li>
                  <strong className="font-medium text-zinc-950">
                    Strictly Necessary Session Cookie:
                  </strong>{" "}
                  Launching the interactive demo sets a single{" "}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                    HttpOnly
                  </code>{" "}
                  cookie (
                  <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                    relayops_guest_session
                  </code>
                  ) signed with HMAC-SHA256 and valid for 60 minutes to isolate
                  your temporary workspace from other visitors.
                </li>
                <li>
                  <strong className="font-medium text-zinc-950">
                    Virtual Sandbox Isolation:
                  </strong>{" "}
                  All emails composed, queued, or scheduled in Guest Mode are
                  captured strictly inside an isolated PostgreSQL virtual inbox
                  using Nodemailer&apos;s in-memory{" "}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                    streamTransport
                  </code>
                  . No external SMTP or Gmail deliveries are ever made from a
                  guest session.
                </li>
              </ul>
            </section>

            <section className="space-y-2.5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                3. Bot Protection &amp; Rate-Limiting Logs
              </h2>
              <p>
                To prevent automated abuse of free-tier infrastructure and LLM
                quotas, RelayOps uses Cloudflare Turnstile for human verification
                during guest session creation alongside temporary Redis IP
                counters and standard reverse-proxy/application server logs. IP
                rate-limit counters and operational logs are retained for up to
                24 hours strictly for abuse prevention and reliability
                diagnostics.
              </p>
            </section>

            <section className="space-y-2.5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                4. Third-Party AI Processing
              </h2>
              <p>
                Campaign briefs, sample leads, or prospect reply snippets that
                you explicitly submit into{" "}
                <strong className="font-medium text-zinc-950">
                  Campaign Agent
                </strong>{" "}
                or{" "}
                <strong className="font-medium text-zinc-950">
                  Reply Triage
                </strong>{" "}
                are transmitted on-demand to the{" "}
                <strong className="font-medium text-zinc-950">Groq API</strong>{" "}
                and/or{" "}
                <strong className="font-medium text-zinc-950">
                  Google Gemini API
                </strong>{" "}
                to generate structured drafts or classifications. Please do not
                enter sensitive, regulated, or confidential personal data into
                the public sandbox demo. When the guest AI quota is reached,
                RelayOps returns cached, pre-authored demo outputs locally
                without calling external LLM APIs.
              </p>
            </section>

            <section className="space-y-2.5">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                5. Automatic Deletion
              </h2>
              <p>
                Guest sessions expire automatically 60 minutes after creation. A
                background two-phase reconciliation sweeper cancels any
                remaining queued jobs, clears associated Redis demo keys, and
                permanently deletes the temporary guest user, campaigns, AI run
                traces, and captured sandbox messages from PostgreSQL after a
                brief 2-minute drain window.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-base font-semibold tracking-tight text-zinc-950">
                6. Restricted Developer Mode (Authorized Accounts Only)
              </h2>
              <p>
                RelayOps maintains a separate Developer Mode protected by Google
                OAuth (
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                  openid
                </code>
                ,{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                  email
                </code>
                ,{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                  profile
                </code>
                , and{" "}
                <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-xs text-zinc-900">
                  gmail.send
                </code>
                ) operating in Google Cloud Testing mode and restricted solely
                to allowlisted developer accounts.
              </p>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-zinc-900"
                    strokeWidth={1.75}
                  />
                  <div className="space-y-2">
                    <p className="font-medium text-zinc-950">
                      RelayOps&apos; use and transfer to any other app of
                      information received from Google APIs will adhere to the{" "}
                      <a
                        href="https://developers.google.com/terms/api-services-user-data-policy"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        Google API Services User Data Policy
                      </a>
                      , including the Limited Use requirements.
                    </p>
                    <ul className="list-disc space-y-1.5 pl-4 text-xs text-zinc-600">
                      <li>
                        RelayOps does not read, scan, index, or store incoming
                        messages from your Gmail inbox.
                      </li>
                      <li>
                        RelayOps does not sell Google user data, use it for
                        advertising, or use Google Workspace/Gmail user data to
                        train generalized AI or ML models.
                      </li>
                      <li>
                        Authorized developer OAuth refresh tokens are encrypted
                        at rest using{" "}
                        <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px] text-zinc-800">
                          AES-256-GCM
                        </code>{" "}
                        in PostgreSQL and are never returned to browsers or
                        client sessions.
                      </li>
                    </ul>
                  </div>
                </div>
              </div>

              <div className="flex items-start gap-2.5 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-600">
                <Lock
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500"
                  strokeWidth={1.75}
                />
                <span>
                  Authorized developers can revoke Gmail permissions at any time
                  from{" "}
                  <a
                    href="https://myaccount.google.com/permissions"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-blue-600 hover:underline"
                  >
                    Google Account Permissions
                  </a>{" "}
                  or email{" "}
                  <a
                    href="mailto:abhisooryavamshi99@gmail.com"
                    className="font-mono text-blue-600 hover:underline"
                  >
                    abhisooryavamshi99@gmail.com
                  </a>{" "}
                  to request account deletion.
                </span>
              </div>
            </section>
          </div>
        </article>

        <footer className="mt-6 flex flex-wrap items-center justify-between gap-3 text-xs text-zinc-500">
          <span>RelayOps — Distributed Agentic Email Execution Engine</span>
          <div className="flex items-center gap-5">
            <Link href="/about" className="transition-colors hover:text-zinc-950">
              Architecture &amp; Benchmarks
            </Link>
            <Link href="/login" className="transition-colors hover:text-zinc-950">
              Launch Demo / Sign In
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
