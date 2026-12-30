"use client";

import { ArrowUpRight, Mail, RefreshCw, Search } from "lucide-react";
import type {
  DashboardStats,
  EmailJob,
  EmailStatus,
  UserRole,
} from "@relayops/shared";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { TableSkeleton } from "./ui/Skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "./ui/Table";

export type EmailTab = "scheduled" | "sent" | "failed" | "all";

export interface EmailsViewProps {
  role?: UserRole;
  emails: EmailJob[];
  stats: DashboardStats | null;
  loading: boolean;
  activeTab: EmailTab;
  onTabChange: (tab: EmailTab) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  autoRefresh: boolean;
  onToggleAutoRefresh: () => void;
  onRefresh: () => void;
  onSelectEmail: (email: EmailJob) => void;
  onOpenCompose: () => void;
}

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function statusBadgeVariant(status: EmailStatus) {
  return status;
}

export function EmailsView({
  role = "developer",
  emails,
  stats,
  loading,
  activeTab,
  onTabChange,
  searchQuery,
  onSearchChange,
  autoRefresh,
  onToggleAutoRefresh,
  onRefresh,
  onSelectEmail,
  onOpenCompose,
}: EmailsViewProps) {
  const totalAll = stats
    ? stats.scheduled + stats.processing + stats.sent + stats.failed
    : null;

  const tabs: { key: EmailTab; label: string; count: number | null }[] = [
    { key: "scheduled", label: "Scheduled", count: stats?.scheduled ?? null },
    { key: "sent", label: "Sent", count: stats?.sent ?? null },
    { key: "failed", label: "Failed", count: stats?.failed ?? null },
    { key: "all", label: "All", count: totalAll },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 border-b border-zinc-200 sm:flex-row sm:items-center sm:justify-between">
        <div className="-mb-px flex items-center gap-5 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onTabChange(tab.key)}
                className={`inline-flex shrink-0 items-center gap-2 border-b-2 pb-3 text-sm font-medium transition-colors ${
                  isActive
                    ? "border-zinc-950 text-zinc-950"
                    : "border-transparent text-zinc-500 hover:text-zinc-900"
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== null ? (
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[11px] tabular-nums ${
                      isActive
                        ? "bg-zinc-900 text-white"
                        : "bg-zinc-100 text-zinc-600"
                    }`}
                  >
                    {tab.count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2.5 sm:pb-3">
          <div className="relative min-w-[220px] flex-1 sm:w-64 sm:flex-initial">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
              strokeWidth={1.75}
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search recipient, subject, or body..."
              aria-label="Search emails"
              className="h-8 w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-3 text-xs text-zinc-950 placeholder:text-zinc-400 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
            />
          </div>

          <button
            type="button"
            onClick={onToggleAutoRefresh}
            aria-pressed={autoRefresh}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              autoRefresh
                ? "border-zinc-300 bg-zinc-100 text-zinc-950"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                autoRefresh ? "bg-emerald-500" : "bg-zinc-400"
              }`}
            />
            Auto-refresh
          </button>

          <Button
            variant="secondary"
            size="sm"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            Refresh
          </Button>
        </div>
      </div>

      {loading && emails.length === 0 ? (
        <TableSkeleton rows={6} columns={5} />
      ) : emails.length === 0 ? (
        <EmptyState
          icon={<Mail className="h-5 w-5" strokeWidth={1.75} />}
          title={
            searchQuery.trim()
              ? "No matching email jobs"
              : "No email jobs in this view"
          }
          description={
            searchQuery.trim()
              ? "Try adjusting your search terms or switching status tabs."
              : "Schedule a new campaign to queue outbound deliveries."
          }
          action={
            searchQuery.trim() ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onSearchChange("")}
              >
                Clear Search
              </Button>
            ) : (
              <Button variant="primary" size="sm" onClick={onOpenCompose}>
                Compose Campaign
              </Button>
            )
          }
        />
      ) : (
        <Table>
          <TableHead>
            <tr className="h-10">
              <TableHeaderCell>Recipient</TableHeaderCell>
              <TableHeaderCell>Subject</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Scheduled / Sent At</TableHeaderCell>
              <TableHeaderCell className="text-right">Attempts</TableHeaderCell>
              <TableHeaderCell className="text-right">Action</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {emails.map((email) => (
              <TableRow
                key={email.id}
                onClick={() => onSelectEmail(email)}
                className="cursor-pointer"
              >
                <TableCell className="font-mono text-xs font-medium text-zinc-950">
                  {email.recipient}
                </TableCell>
                <TableCell className="max-w-[280px] truncate text-zinc-700">
                  {email.subject}
                </TableCell>
                <TableCell>
                  <Badge variant={statusBadgeVariant(email.status)}>
                    {email.status}
                  </Badge>
                </TableCell>
                <TableCell className="font-mono text-xs tabular-nums text-zinc-600">
                  {formatShortTimestamp(email.sentAt ?? email.scheduledAt)}
                </TableCell>
                <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-600">
                  {email.attempts}
                </TableCell>
                <TableCell className="text-right">
                  {role === "guest" && email.status === "sent" ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-600">
                      Inspect Sandbox
                      <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </span>
                  ) : email.status === "sent" && email.previewUrl ? (
                    <a
                      href={email.previewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline"
                    >
                      View Email
                      <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </a>
                  ) : (
                    <span className="text-xs text-zinc-400">Details</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
