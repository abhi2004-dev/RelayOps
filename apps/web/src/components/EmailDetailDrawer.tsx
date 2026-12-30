"use client";

import { useEffect, useState } from "react";
import { ArrowUpRight, Shield, X } from "lucide-react";
import type { EmailJob, SandboxMessage, UserRole } from "@relayops/shared";
import { Badge } from "./ui/Badge";
import { Skeleton } from "./ui/Skeleton";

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
  role = "developer",
  userId,
  devToken,
  onClose,
}: {
  email: EmailJob | null;
  role?: UserRole;
  userId?: string;
  devToken?: string;
  onClose: () => void;
}) {
  const [sandboxMessage, setSandboxMessage] = useState<SandboxMessage | null>(
    null,
  );
  const [sandboxLoading, setSandboxLoading] = useState(false);
  const [sandboxError, setSandboxError] = useState<string | null>(null);
  const [sandboxTab, setSandboxTab] = useState<"rendered" | "mime">("rendered");

  useEffect(() => {
    if (!email) return;

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [email, onClose]);

  useEffect(() => {
    if (!email || role !== "guest" || email.status !== "sent") {
      setSandboxMessage(null);
      setSandboxError(null);
      setSandboxLoading(false);
      return;
    }

    let cancelled = false;
    setSandboxLoading(true);
    setSandboxError(null);
    setSandboxTab("rendered");

    const headers: Record<string, string> = {};
    if (userId) headers["x-user-id"] = userId;
    if (devToken) headers["x-dev-token"] = devToken;

    fetch(`/api/sandbox/messages/${email.id}`, {
      headers,
      credentials: "include",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error("Sandbox capture record unavailable");
        }
        const data = (await res.json()) as { message?: SandboxMessage };
        if (!cancelled) {
          setSandboxMessage(data.message ?? null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSandboxError(
            err instanceof Error
              ? err.message
              : "Failed to load virtual sandbox message.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setSandboxLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [email, role, userId, devToken]);

  if (!email) return null;

  const isGuestSent = role === "guest" && email.status === "sent";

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
            {isGuestSent ? (
              <div className="mb-2">
                <Badge
                  variant="scheduled"
                  className="gap-1 font-mono text-[10px]"
                >
                  <Shield className="h-3 w-3" strokeWidth={1.75} />
                  CAPTURED IN VIRTUAL SANDBOX (NOT SENT EXTERNALLY)
                </Badge>
              </div>
            ) : null}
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
          {isGuestSent ? (
            sandboxLoading ? (
              <div className="space-y-3">
                <Skeleton className="h-28 w-full rounded-xl" />
                <Skeleton className="h-48 w-full rounded-xl" />
              </div>
            ) : sandboxMessage ? (
              <>
                <dl className="grid grid-cols-1 gap-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      From
                    </dt>
                    <dd className="mt-1 break-all font-mono text-zinc-950">
                      {sandboxMessage.fromAddress}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      To
                    </dt>
                    <dd className="mt-1 break-all font-mono text-zinc-950">
                      {sandboxMessage.toAddress}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      Subject
                    </dt>
                    <dd className="mt-1 text-sm font-medium text-zinc-950">
                      {sandboxMessage.subject}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      Delivery Latency
                    </dt>
                    <dd className="mt-1 font-mono tabular-nums text-zinc-950">
                      {sandboxMessage.deliveryLatencyMs} ms
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      Captured Timestamp
                    </dt>
                    <dd className="mt-1 font-mono tabular-nums text-zinc-700">
                      {formatTimestamp(sandboxMessage.createdAt)}
                    </dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="font-medium uppercase tracking-wider text-zinc-500">
                      Message-ID
                    </dt>
                    <dd className="mt-1 break-all font-mono text-zinc-700">
                      {email.messageId ||
                        String(sandboxMessage.headersJson["message-id"] ?? "—")}
                    </dd>
                  </div>
                </dl>

                <div>
                  <div className="flex items-center justify-between border-b border-zinc-200">
                    <div className="-mb-px flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => setSandboxTab("rendered")}
                        className={`border-b-2 pb-2 text-xs font-medium transition-colors ${
                          sandboxTab === "rendered"
                            ? "border-zinc-950 text-zinc-950"
                            : "border-transparent text-zinc-500 hover:text-zinc-900"
                        }`}
                      >
                        Rendered Email
                      </button>
                      <button
                        type="button"
                        onClick={() => setSandboxTab("mime")}
                        className={`border-b-2 pb-2 text-xs font-medium transition-colors ${
                          sandboxTab === "mime"
                            ? "border-zinc-950 text-zinc-950"
                            : "border-transparent text-zinc-500 hover:text-zinc-900"
                        }`}
                      >
                        Raw RFC 2822 MIME
                      </button>
                    </div>
                  </div>

                  {sandboxTab === "rendered" ? (
                    <pre className="mt-3 whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-4 font-sans text-sm leading-relaxed text-zinc-800">
                      {sandboxMessage.textBody}
                    </pre>
                  ) : (
                    <pre className="mt-3 max-h-[380px] overflow-auto whitespace-pre-wrap break-all rounded-xl border border-zinc-200 bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100">
                      {sandboxMessage.rawMime}
                    </pre>
                  )}
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                {sandboxError || "Virtual sandbox payload unavailable."}
              </div>
            )
          ) : (
            <>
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
                    SMTP / Gmail Message ID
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
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
