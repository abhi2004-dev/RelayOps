"use client";

import { useState, type FormEvent } from "react";
import { Info, Loader2, MessageSquareCode, ShieldCheck } from "lucide-react";
import type {
  AgentRun,
  ReplyTriageAction,
  ReplyTriageLabel,
  ReplyTriageResult,
  UserRole,
} from "@relayops/shared";
import { Badge, type BadgeVariant } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { Input, Textarea } from "./ui/Input";

interface SampleReply {
  label: string;
  senderEmail: string;
  replyText: string;
}

const SAMPLE_REPLIES: SampleReply[] = [
  {
    label: "Interested",
    senderEmail: "cto@finpay.in",
    replyText:
      "Timing is actually pretty good. Can you send over pricing tiers and a quick overview before we book 15 mins on Thursday?",
  },
  {
    label: "Polite No",
    senderEmail: "vp.eng@acme.io",
    replyText:
      "Thanks for reaching out, appreciate the note, but we built our email pipeline in-house and this isn't a priority for us this half.",
  },
  {
    label: "Out of Office",
    senderEmail: "alex@northstar.co",
    replyText:
      "Automatic reply: I am currently out of the office on annual leave with limited access to email and will return Monday, Dec 14.",
  },
  {
    label: "Unsubscribe",
    senderEmail: "ops@clearvault.co",
    replyText:
      "Please remove me from your mailing list immediately and do not contact this address again.",
  },
];

function categoryBadgeVariant(label: ReplyTriageLabel): BadgeVariant {
  switch (label) {
    case "interested":
      return "sent";
    case "out_of_office":
      return "scheduled";
    case "unsubscribe":
      return "failed";
    case "wrong_person":
      return "processing";
    case "not_interested":
      return "neutral";
  }
}

function formatActionLabel(action: ReplyTriageAction): string {
  switch (action) {
    case "notify_slack_and_pause":
      return "Notify Slack & Pause Sequence";
    case "pause_sequence":
      return "Pause Sequence";
    case "reschedule_later":
      return "Reschedule for Return Date";
    case "suppress_permanently":
      return "Suppress Permanently (Do Not Contact)";
    case "human_review":
      return "Route to Human Review";
  }
}

export function ReplyTriageView({
  role = "developer",
  userId,
  devToken,
  onQuotaChange,
  onToast,
}: {
  role?: UserRole;
  userId?: string;
  devToken?: string;
  onQuotaChange?: () => void;
  onToast: (variant: "success" | "error", message: string) => void;
}) {
  const [replyText, setReplyText] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [replyError, setReplyError] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);

  const [result, setResult] = useState<ReplyTriageResult | null>(null);
  const [runMeta, setRunMeta] = useState<AgentRun | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!replyText.trim()) {
      setReplyError("Paste a prospect reply to classify.");
      return;
    }

    setReplyError(undefined);
    setLoading(true);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (role !== "guest") {
        if (userId) headers["x-user-id"] = userId;
        if (devToken) headers["x-dev-token"] = devToken;
      }

      const res = await fetch("/api/agent/triage-reply", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({
          replyText: replyText.trim(),
          ...(senderEmail.trim() ? { senderEmail: senderEmail.trim() } : {}),
        }),
      });

      const data = (await res.json()) as {
        result?: ReplyTriageResult;
        run?: AgentRun;
        isFallbackDemo?: boolean;
        fallbackReason?: string;
        error?: string;
      };

      if (!res.ok || !data.result) {
        onToast("error", data.error || "Failed to classify reply.");
        return;
      }

      setResult(data.result);
      setRunMeta(
        data.run
          ? {
              ...data.run,
              ...(data.isFallbackDemo ? { isFallbackDemo: true } : {}),
              ...(data.fallbackReason
                ? { fallbackReason: data.fallbackReason }
                : {}),
            }
          : null,
      );
      onQuotaChange?.();
    } catch (err) {
      onToast(
        "error",
        err instanceof Error ? err.message : "Network error classifying reply.",
      );
    } finally {
      setLoading(false);
    }
  }

  const confidencePct = result ? Math.round(result.confidence * 100) : 0;
  const triggeredHumanGate = result ? result.confidence < 0.75 : false;
  const totalTokens = runMeta ? runMeta.inputTokens + runMeta.outputTokens : 0;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* Left Card: Input & Sample Presets */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <div className="border-b border-zinc-200 pb-3">
          <h2 className="text-sm font-semibold text-zinc-950">
            Reply Triage Simulator
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            Classify inbound prospect replies into structured automation actions
            with a 75% confidence gate.
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div className="space-y-2">
            <span className="block text-xs font-medium text-zinc-700">
              Sample Replies
            </span>
            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_REPLIES.map((sample) => (
                <button
                  key={sample.label}
                  type="button"
                  onClick={() => {
                    setReplyText(sample.replyText);
                    setSenderEmail(sample.senderEmail);
                    setReplyError(undefined);
                  }}
                  className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                >
                  {sample.label}
                </button>
              ))}
            </div>
          </div>

          <Input
            id="triage-sender-email"
            type="email"
            label="Prospect Email (Optional)"
            placeholder="prospect@company.com"
            value={senderEmail}
            onChange={(e) => setSenderEmail(e.target.value)}
            className="font-mono text-xs"
          />

          <Textarea
            id="triage-reply-text"
            label="Inbound Email Reply"
            rows={6}
            placeholder="Paste an incoming email reply here..."
            value={replyText}
            onChange={(e) => {
              setReplyText(e.target.value);
              if (replyError) setReplyError(undefined);
            }}
            error={replyError}
          />

          <div className="flex justify-end border-t border-zinc-200 pt-4">
            <Button type="submit" variant="primary" disabled={loading}>
              {loading ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    strokeWidth={1.75}
                  />
                  Classifying...
                </>
              ) : (
                <>
                  <MessageSquareCode className="h-4 w-4" strokeWidth={1.75} />
                  Classify Reply
                </>
              )}
            </Button>
          </div>
        </form>
      </section>

      {/* Right Card: Structured Result */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <div className="flex items-center justify-between border-b border-zinc-200 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-950">
              Classification Output
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Validated against ReplyTriageResultSchema and logged to
              agent_runs.
            </p>
          </div>
          {runMeta ? (
            <span className="font-mono text-xs tabular-nums text-zinc-500">
              {totalTokens.toLocaleString()} tokens · $
              {runMeta.estimatedCostUsd.toFixed(4)}
            </span>
          ) : null}
        </div>

        {!result ? (
          <div className="mt-4">
            <EmptyState
              icon={<MessageSquareCode className="h-5 w-5" strokeWidth={1.75} />}
              title="No reply classified yet"
              description="Select a sample reply or paste an inbound email on the left, then click Classify Reply."
            />
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            {runMeta?.isFallbackDemo ? (
              <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                <Info
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                  strokeWidth={1.75}
                />
                <span>
                  <strong className="font-medium">Cached Demo Output</strong> —{" "}
                  Live demo AI quota reached.
                </span>
              </div>
            ) : null}

            <div className="flex items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 p-4">
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                  Predicted Category
                </p>
                <div className="mt-2">
                  <Badge
                    variant={categoryBadgeVariant(result.label)}
                    className="font-mono"
                  >
                    {result.label}
                  </Badge>
                </div>
              </div>

              <div className="text-right">
                <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                  Model
                </p>
                <p className="mt-2 font-mono text-xs text-zinc-700">
                  {runMeta?.model ?? "gemini-3.5-flash-lite"}
                </p>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-zinc-200 bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                  Confidence Score
                </span>
                <span className="font-mono text-sm font-semibold tabular-nums text-zinc-950">
                  {confidencePct}%
                </span>
              </div>

              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-100">
                <div
                  className={`h-full rounded-full transition-all ${
                    triggeredHumanGate ? "bg-amber-500" : "bg-zinc-900"
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, confidencePct))}%` }}
                />
              </div>

              {triggeredHumanGate ? (
                <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Confidence is below 75% — automatic{" "}
                  <strong className="font-semibold">Human Review Gate</strong>{" "}
                  triggered (`human_review`).
                </p>
              ) : null}
            </div>

            <div className="rounded-xl border border-zinc-200 bg-white p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Recommended Automated Action
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-sm font-medium text-zinc-950">
                  <ShieldCheck
                    className="h-4 w-4 text-zinc-600"
                    strokeWidth={1.75}
                  />
                  {formatActionLabel(result.recommendedAction)}
                </span>
                <code className="rounded border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-xs text-zinc-700">
                  {result.recommendedAction}
                </code>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-zinc-50 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                Reasoning
              </p>
              <p className="mt-1.5 text-sm leading-relaxed text-zinc-700">
                {result.reasoning}
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
