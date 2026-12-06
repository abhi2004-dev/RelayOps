"use client";

import { useCallback, useEffect, useState } from "react";
import {
  HealthResponseSchema,
  type DependencyStatus,
  type HealthResponse,
} from "@relayops/shared";

type BadgeState = DependencyStatus | "checking";

interface ServiceCardProps {
  label: string;
  description: string;
  state: BadgeState;
}

function StatusBadge({ state }: { state: BadgeState }) {
  if (state === "checking") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-800/70 px-3 py-1 text-xs font-medium text-zinc-300">
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
        Checking
      </span>
    );
  }

  if (state === "up") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
        <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]" />
        Online
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs font-medium text-rose-300">
      <span className="h-2 w-2 rounded-full bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.75)]" />
      Offline
    </span>
  );
}

function ServiceCard({ label, description, state }: ServiceCardProps) {
  return (
    <div className="flex items-center justify-between rounded-xl border border-zinc-800/90 bg-zinc-900/70 px-5 py-4 transition-colors hover:border-zinc-700/80">
      <div>
        <h2 className="text-sm font-semibold text-zinc-100">{label}</h2>
        <p className="mt-0.5 text-xs text-zinc-400">{description}</p>
      </div>
      <StatusBadge state={state} />
    </div>
  );
}

export default function HomePage() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const fetchHealth = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const data: unknown = await response.json();
      const parsed = HealthResponseSchema.safeParse(data);

      if (!parsed.success) {
        setApiReachable(false);
        setHealth(null);
        setError("Received unexpected health payload from API.");
        return;
      }

      setApiReachable(true);
      setHealth(parsed.data);
    } catch (err) {
      setApiReachable(false);
      setHealth(null);
      setError(
        err instanceof Error ? err.message : "Unable to reach /api/health.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const apiState: BadgeState =
    loading && apiReachable === null
      ? "checking"
      : apiReachable
        ? "up"
        : "down";
  const dbState: BadgeState =
    loading && health === null ? "checking" : (health?.db ?? "down");
  const redisState: BadgeState =
    loading && health === null ? "checking" : (health?.redis ?? "down");

  return (
    <main className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden px-6 py-16">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(16,185,129,0.12),transparent_55%)]"
      />

      <section className="relative w-full max-w-2xl rounded-2xl border border-zinc-800 bg-zinc-900/60 p-8 shadow-2xl backdrop-blur">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center rounded-md border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider text-emerald-300">
              System Telemetry
            </span>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-zinc-50 sm:text-3xl">
              RelayOps — Agentic Outreach &amp; Delivery Engine
            </h1>
            <p className="mt-2 text-sm text-zinc-400">
              Live infrastructure health for the API gateway, PostgreSQL store,
              and Redis queue broker.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void fetchHealth()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-800 px-4 py-2 text-xs font-medium text-zinc-100 transition hover:border-zinc-600 hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>

        <div className="mt-8 space-y-3">
          <ServiceCard
            label="API"
            description="Express HTTP control plane (/api/health)"
            state={apiState}
          />
          <ServiceCard
            label="Postgres"
            description="Primary relational store (SELECT 1)"
            state={dbState}
          />
          <ServiceCard
            label="Redis"
            description="BullMQ queue & cache broker (PING)"
            state={redisState}
          />
        </div>

        {error ? (
          <div className="mt-5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            {error}
          </div>
        ) : null}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-4 text-xs text-zinc-500">
          <span>
            Overall status:{" "}
            <strong className="font-medium text-zinc-300">
              {health?.status ?? (loading ? "checking" : "unreachable")}
            </strong>
          </span>
          <span>
            Last checked:{" "}
            {health?.timestamp
              ? new Date(health.timestamp).toLocaleTimeString()
              : "—"}
          </span>
        </div>
      </section>
    </main>
  );
}
