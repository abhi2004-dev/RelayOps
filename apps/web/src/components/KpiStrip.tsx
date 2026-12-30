import type { DashboardStats, UserRole } from "@relayops/shared";
import { Skeleton } from "./ui/Skeleton";

export function KpiStrip({
  stats,
  loading,
  role = "developer",
}: {
  stats: DashboardStats | null;
  loading: boolean;
  role?: UserRole;
}) {
  if (loading && !stats) {
    return (
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="rounded-xl border border-zinc-200 bg-white p-4"
          >
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-7 w-16" />
            <Skeleton className="mt-2 h-3 w-28" />
          </div>
        ))}
      </div>
    );
  }

  const isGuest = role === "guest";
  const scheduled = stats?.scheduled ?? 0;
  const sent = stats?.sent ?? 0;
  const failed = stats?.failed ?? 0;
  const currentHourSent = stats?.currentHourSent ?? 0;
  const hourlyLimit = Math.max(1, stats?.hourlyLimit ?? 50);
  const usagePct = Math.min(100, Math.round((currentHourSent / hourlyLimit) * 100));

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Scheduled
        </p>
        <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-950">
          {scheduled}
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          Waiting / delayed in queue
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Sent
        </p>
        <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-950">
          {sent}
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          {isGuest ? "Captured in Virtual Sandbox" : "Delivered via SMTP / Gmail"}
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Failed
        </p>
        <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-950">
          {failed}
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          Exhausted retry attempts
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-4">
        <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          {isGuest ? "Rate Window (60s Demo · Prod: 1hr)" : "Hourly Rate Usage"}
        </p>
        <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-zinc-950">
          {currentHourSent}{" "}
          <span className="text-sm font-normal text-zinc-500">
            / {hourlyLimit}
          </span>
        </p>
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
          <div
            className="h-full rounded-full bg-zinc-900 transition-all"
            style={{ width: `${usagePct}%` }}
          />
        </div>
      </div>
    </div>
  );
}
