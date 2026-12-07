"use client";

import { useEffect } from "react";
import { ArrowUpRight, X } from "lucide-react";
import type { EmailJob } from "@relayops/shared";
import { Badge } from "./ui/Badge";

function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function EmailDetailDrawer({
  email,
  onClose,
}: {
  email: EmailJob | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!email) return;

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [email, onClose]);

  if (!email) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Email delivery details"
      className="fixed inset-0 z-40 flex justify-end bg-zinc-950/25"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-zinc-200 px-6 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Badge variant={email.status}>{email.status}</Badge>
              <span className="truncate font-mono text-xs text-zinc-500">
                {email.id}
              </span>
            </div>
            <h2 className="mt-2 truncate text-base font-semibold text-zinc-950">
              {email.subject}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          <dl className="grid grid-cols-1 gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs sm:grid-cols-2">
            <div>
              <dt className="font-medium uppercase tracking-wider text-zinc-500">
                Recipient
              </dt>
              <dd className="mt-1 break-all font-mono text-zinc-950">
                {email.recipient}
              </dd>
            </div>
            <div>
              <dt className="font-medium uppercase tracking-wider text-zinc-500">
                Attempts
              </dt>
              <dd className="mt-1 font-mono tabular-nums text-zinc-950">
                {email.attempts}
              </dd>
            </div>
            <div>
              <dt className="font-medium uppercase tracking-wider text-zinc-500">
                Scheduled At
              </dt>
              <dd className="mt-1 font-mono tabular-nums text-zinc-700">
                {formatTimestamp(email.scheduledAt)}
              </dd>
            </div>
            <div>
              <dt className="font-medium uppercase tracking-wider text-zinc-500">
                Sent At
              </dt>
              <dd className="mt-1 font-mono tabular-nums text-zinc-700">
                {formatTimestamp(email.sentAt)}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-medium uppercase tracking-wider text-zinc-500">
                SMTP Message ID
              </dt>
              <dd className="mt-1 break-all font-mono text-zinc-700">
                {email.messageId || "—"}
              </dd>
            </div>
          </dl>

          {email.lastError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-rose-700">
                Last Delivery Error
              </p>
              <p className="mt-1 break-words font-mono text-xs text-rose-800">
                {email.lastError}
              </p>
            </div>
          ) : null}

          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Message Body
              </h3>
              {email.previewUrl ? (
                <a
                  href={email.previewUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                >
                  View Email
                  <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                </a>
              ) : null}
            </div>
            <pre className="mt-2 whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-4 font-sans text-sm leading-relaxed text-zinc-800">
              {email.body}
            </pre>
          </div>
        </div>
      </aside>
    </div>
  );
}
