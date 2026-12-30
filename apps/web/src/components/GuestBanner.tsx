"use client";

import { useEffect, useState } from "react";
import { Clock, Loader2, LogOut, Play, RotateCcw, Shield } from "lucide-react";
import type { GuestQuotas } from "@relayops/shared";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";

export interface GuestBannerProps {
  expiresAt: string;
  quotas: GuestQuotas | null;
  runningBurst: boolean;
  resetting: boolean;
  exiting: boolean;
  onRunDemoBurst: () => void;
  onResetDemo: () => void;
  onExitDemo: () => void;
}

function formatRemainingTime(expiresAtIso: string, nowMs: number): string {
  const diffMs = Math.max(0, Date.parse(expiresAtIso) - nowMs);
  const totalMinutes = Math.ceil(diffMs / 60_000);
  if (totalMinutes <= 0) return "Expired";
  return `${totalMinutes}m left`;
}

export function GuestBanner({
  expiresAt,
  quotas,
  runningBurst,
  resetting,
  exiting,
  onRunDemoBurst,
  onResetDemo,
  onExitDemo,
}: GuestBannerProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  const planRemaining = quotas
    ? Math.max(0, quotas.campaignAgentLimit - quotas.campaignAgentUsed)
    : 3;
  const planLimit = quotas?.campaignAgentLimit ?? 3;
  const triageRemaining = quotas
    ? Math.max(0, quotas.replyTriageLimit - quotas.replyTriageUsed)
    : 5;
  const triageLimit = quotas?.replyTriageLimit ?? 5;
  const burstUsed = quotas?.demoBurstUsed ?? 0;
  const burstLimit = quotas?.demoBurstLimit ?? 3;

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-zinc-800">
          <Badge variant="scheduled" className="gap-1 font-mono text-[10px]">
            <Shield className="h-3 w-3" strokeWidth={1.75} />
            SANDBOX MODE
          </Badge>
          <span className="font-medium text-zinc-900">
            Virtual Inbox Only — no external emails are sent
          </span>
          <span className="hidden text-zinc-300 sm:inline">|</span>
          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-700">
            <Clock className="h-3.5 w-3.5 text-amber-700" strokeWidth={1.75} />
            {formatRemainingTime(expiresAt, nowMs)}
          </span>
          <span className="hidden text-zinc-300 sm:inline">·</span>
          <span
            title={`Reply Triage remaining: ${triageRemaining}/${triageLimit} · Demo bursts used: ${burstUsed}/${burstLimit}`}
            className="font-mono text-[11px] tabular-nums text-zinc-700"
          >
            {planRemaining}/{planLimit} AI runs · {triageRemaining}/{triageLimit}{" "}
            triage
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="sm"
            onClick={onRunDemoBurst}
            disabled={runningBurst || resetting || burstUsed >= burstLimit}
          >
            {runningBurst ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Queuing 12-Lead Burst...
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                Run 1-Click Distributed Demo
              </>
            )}
          </Button>

          <Button
            variant="secondary"
            size="sm"
            onClick={onResetDemo}
            disabled={runningBurst || resetting}
          >
            {resetting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
            Reset Demo
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={onExitDemo}
            disabled={exiting}
          >
            <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
            Exit Demo
          </Button>
        </div>
      </div>
    </div>
  );
}
