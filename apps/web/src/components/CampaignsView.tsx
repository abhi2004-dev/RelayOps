"use client";

import { useState } from "react";
import { Ban, Layers, Plus, RefreshCw } from "lucide-react";
import type { CampaignWithCounts } from "@relayops/shared";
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
  onCancelCampaign,
}: {
  campaigns: CampaignWithCounts[];
  loading: boolean;
  onRefresh: () => void;
  onOpenCompose: () => void;
  onCancelCampaign?: (campaignId: string) => Promise<void>;
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  async function handleConfirmCancel(campaignId: string) {
    if (!onCancelCampaign) return;
    setCancellingId(campaignId);
    try {
      await onCancelCampaign(campaignId);
    } finally {
      setCancellingId(null);
      setConfirmingId(null);
    }
  }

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
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Schedule Start</TableHeaderCell>
              <TableHeaderCell className="text-right">Delay</TableHeaderCell>
              <TableHeaderCell className="text-right">Hourly Limit</TableHeaderCell>
              <TableHeaderCell>Delivery Progress</TableHeaderCell>
              <TableHeaderCell className="text-right">Action</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {campaigns.map((campaign) => {
              const total = Math.max(0, campaign.counts.total);
              const sent = campaign.counts.sent;
              const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
              const isCancelled = campaign.status === "cancelled";
              const canCancel =
                !isCancelled &&
                campaign.counts.scheduled > 0 &&
                Boolean(onCancelCampaign);
              const isConfirming = confirmingId === campaign.id;
              const isCancelling = cancellingId === campaign.id;

              return (
                <TableRow key={campaign.id}>
                  <TableCell>
                    <p className="font-medium text-zinc-950">{campaign.name}</p>
                    <p className="max-w-[240px] truncate text-xs text-zinc-500">
                      {campaign.subject}
                    </p>
                  </TableCell>
                  <TableCell>
                    <Badge variant={isCancelled ? "cancelled" : "scheduled"}>
                      {campaign.status}
                    </Badge>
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
                  <TableCell className="min-w-[180px]">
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
                  <TableCell className="text-right">
                    {isCancelled ? (
                      <span className="font-mono text-xs text-zinc-400">
                        Cancelled
                      </span>
                    ) : canCancel ? (
                      isConfirming ? (
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={isCancelling}
                            onClick={() => void handleConfirmCancel(campaign.id)}
                          >
                            {isCancelling ? "Cancelling..." : "Confirm Cancel"}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isCancelling}
                            onClick={() => setConfirmingId(null)}
                          >
                            Keep
                          </Button>
                        </div>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirmingId(campaign.id)}
                        >
                          <Ban className="h-3.5 w-3.5" strokeWidth={1.75} />
                          Cancel Remaining
                        </Button>
                      )
                    ) : (
                      <span className="text-xs text-zinc-400">Complete</span>
                    )}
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
