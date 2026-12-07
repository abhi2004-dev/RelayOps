"use client";

import { Layers, Plus, RefreshCw } from "lucide-react";
import type { CampaignWithCounts } from "@relayops/shared";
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

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function CampaignsView({
  campaigns,
  loading,
  onRefresh,
  onOpenCompose,
}: {
  campaigns: CampaignWithCounts[];
  loading: boolean;
  onRefresh: () => void;
  onOpenCompose: () => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-zinc-600">
          Scheduled outreach batches and per-campaign delivery throughput.
        </p>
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

      {loading && campaigns.length === 0 ? (
        <TableSkeleton rows={5} columns={5} />
      ) : campaigns.length === 0 ? (
        <EmptyState
          icon={<Layers className="h-5 w-5" strokeWidth={1.75} />}
          title="No campaigns created yet"
          description="Create your first campaign by uploading a CSV lead list or pasting recipient emails."
          action={
            <Button variant="primary" size="sm" onClick={onOpenCompose}>
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              Compose Campaign
            </Button>
          }
        />
      ) : (
        <Table>
          <TableHead>
            <tr className="h-10">
              <TableHeaderCell>Campaign</TableHeaderCell>
              <TableHeaderCell>Schedule Start</TableHeaderCell>
              <TableHeaderCell className="text-right">Delay</TableHeaderCell>
              <TableHeaderCell className="text-right">Hourly Limit</TableHeaderCell>
              <TableHeaderCell>Delivery Progress</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {campaigns.map((campaign) => {
              const total = Math.max(0, campaign.counts.total);
              const sent = campaign.counts.sent;
              const pct = total > 0 ? Math.round((sent / total) * 100) : 0;

              return (
                <TableRow key={campaign.id}>
                  <TableCell>
                    <p className="font-medium text-zinc-950">{campaign.name}</p>
                    <p className="max-w-[260px] truncate text-xs text-zinc-500">
                      {campaign.subject}
                    </p>
                  </TableCell>
                  <TableCell className="font-mono text-xs tabular-nums text-zinc-600">
                    {formatTimestamp(campaign.startAt)}
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-600">
                    {campaign.delayMs} ms
                  </TableCell>
                  <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-600">
                    {campaign.hourlyLimit}/hr
                  </TableCell>
                  <TableCell className="min-w-[190px]">
                    <div className="flex items-center justify-between font-mono text-xs tabular-nums">
                      <span className="text-zinc-950">
                        {sent} / {total} sent
                      </span>
                      <span className="text-zinc-500">{pct}%</span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                      <div
                        className="h-full rounded-full bg-zinc-900 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
