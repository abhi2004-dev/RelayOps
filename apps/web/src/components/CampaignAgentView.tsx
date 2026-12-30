"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Upload,
} from "lucide-react";
import {
  AgentCampaignDraftSchema,
  type AgentCampaignDraft,
  type AgentRun,
  type AgentRunStatus,
  type Sender,
  type UserRole,
} from "@relayops/shared";
import { parseStructuredLeadsCsv, type StructuredLead } from "@/lib/recipients";
import { getSenderModeBadge } from "@/lib/senderLabel";
import { Badge, type BadgeVariant } from "./ui/Badge";
import { Button } from "./ui/Button";
import { EmptyState } from "./ui/EmptyState";
import { Input, Select, Textarea } from "./ui/Input";
import { TableSkeleton } from "./ui/Skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "./ui/Table";

const EXAMPLE_PROMPTS = [
  "Pitch RelayOps to Indian Fintech CTOs",
  "Follow-up with SaaS Engineering Leads",
  "Re-engage Dormant Series A Founders",
];

const SAMPLE_TEST_LEADS: StructuredLead[] = [
  {
    email: "aarav.mehta@finpay.in",
    name: "Aarav Mehta",
    company: "FinPay India",
    role: "CTO",
  },
  {
    email: "priya.nair@ledgerstack.io",
    name: "Priya Nair",
    company: "LedgerStack",
    role: "VP Engineering",
  },
  {
    email: "rohan.kapoor@kredflow.com",
    name: "Rohan Kapoor",
    company: "KredFlow",
    role: "Head of Platform",
  },
  {
    email: "ananya.rao@clearvault.co",
    name: "Ananya Rao",
    company: "ClearVault",
    role: "Director of Infrastructure",
  },
  {
    email: "vikram.joshi@paybridge.in",
    name: "Vikram Joshi",
    company: "PayBridge",
    role: "Co-Founder & CTO",
  },
];

function statusToBadge(status: AgentRunStatus): {
  variant: BadgeVariant;
  label: string;
} {
  switch (status) {
    case "pending_approval":
      return { variant: "scheduled", label: "Pending Approval" };
    case "approved":
      return { variant: "sent", label: "Approved" };
    case "completed":
      return { variant: "sent", label: "Completed" };
    case "rejected":
      return { variant: "neutral", label: "Rejected" };
    case "failed":
      return { variant: "failed", label: "Failed" };
  }
}

function formatRunTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatCost(usd: number): string {
  return `$${usd.toFixed(4)}`;
}

export interface CampaignAgentViewProps {
  role?: UserRole;
  senders: Sender[];
  userId?: string;
  devToken?: string;
  onQuotaChange?: () => void;
  onCampaignScheduled: (jobCount: number) => void;
  onToast: (variant: "success" | "error", message: string) => void;
}

export function CampaignAgentView({
  role = "developer",
  senders,
  userId,
  devToken,
  onQuotaChange,
  onCampaignScheduled,
  onToast,
}: CampaignAgentViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [prompt, setPrompt] = useState("");
  const [promptError, setPromptError] = useState<string | undefined>();
  const [leads, setLeads] = useState<StructuredLead[]>([]);
  const [invalidLeadsCount, setInvalidLeadsCount] = useState(0);
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [senderId, setSenderId] = useState("");
  const [startAtLocal, setStartAtLocal] = useState("");
  const [generating, setGenerating] = useState(false);

  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [runsLoading, setRunsLoading] = useState(true);

  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [activeDraft, setActiveDraft] = useState<AgentCampaignDraft | null>(
    null,
  );
  const [editName, setEditName] = useState("");
  const [editSubject, setEditSubject] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editDelayMs, setEditDelayMs] = useState("2000");
  const [editHourlyLimit, setEditHourlyLimit] = useState("50");
  const [editRecipients, setEditRecipients] = useState<string[]>([]);
  const [draftError, setDraftError] = useState<string | undefined>();

  const [traceOpen, setTraceOpen] = useState(false);
  const [expandedToolIdx, setExpandedToolIdx] = useState<number | null>(null);
  const [submittingDecision, setSubmittingDecision] = useState(false);

  useEffect(() => {
    if (!senderId && senders.length > 0) {
      setSenderId(senders[0].id);
    }
  }, [senders, senderId]);

  const buildHeaders = useCallback(
    (includeJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (includeJson) headers["Content-Type"] = "application/json";
      if (role !== "guest") {
        if (userId) headers["x-user-id"] = userId;
        if (devToken) headers["x-dev-token"] = devToken;
      }
      return headers;
    },
    [role, userId, devToken],
  );

  const loadRunIntoPanel = useCallback((run: AgentRun) => {
    setActiveRun(run);
    setDraftError(undefined);
    setTraceOpen(false);
    setExpandedToolIdx(null);

    const parsed = AgentCampaignDraftSchema.safeParse(run.draftPayload);
    if (parsed.success) {
      setActiveDraft(parsed.data);
      setEditName(parsed.data.campaignName);
      setEditSubject(parsed.data.subject);
      setEditBody(parsed.data.body);
      setEditDelayMs(String(parsed.data.recommendedDelayMs));
      setEditHourlyLimit(String(parsed.data.recommendedHourlyLimit));
      setEditRecipients(parsed.data.recipients);
    } else {
      setActiveDraft(null);
    }
  }, []);

  const fetchRuns = useCallback(async () => {
    setRunsLoading(true);
    try {
      const res = await fetch("/api/agent/runs", {
        headers: buildHeaders(),
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { runs: AgentRun[] };
      setRuns(data.runs ?? []);
    } finally {
      setRunsLoading(false);
    }
  }, [buildHeaders]);

  useEffect(() => {
    void fetchRuns();
  }, [fetchRuns]);

  async function handleCsvFile(file: File) {
    try {
      const parsed = await parseStructuredLeadsCsv(file);
      setLeads(parsed.leads);
      setInvalidLeadsCount(parsed.invalidCount);
      setCsvFileName(file.name);
    } catch {
      onToast("error", "Failed to parse CSV file.");
    }
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleCsvFile(file);
    }
  }

  async function handleGeneratePlan(event: FormEvent) {
    event.preventDefault();
    if (!prompt.trim()) {
      setPromptError("Enter a campaign brief to generate a draft.");
      return;
    }

    setPromptError(undefined);
    setGenerating(true);

    try {
      const startIso =
        startAtLocal && !Number.isNaN(Date.parse(startAtLocal))
          ? new Date(startAtLocal).toISOString()
          : undefined;

      const res = await fetch("/api/agent/plan", {
        method: "POST",
        headers: buildHeaders(true),
        credentials: "include",
        body: JSON.stringify({
          prompt: prompt.trim(),
          leads,
          senderId: senderId || undefined,
          startAt: startIso,
        }),
      });

      const data = (await res.json()) as {
        run?: AgentRun;
        isFallbackDemo?: boolean;
        fallbackReason?: string;
        error?: string;
      };
      if (!res.ok || !data.run) {
        onToast("error", data.error || "Failed to generate campaign plan.");
        return;
      }

      const normalizedRun: AgentRun = {
        ...data.run,
        ...(data.isFallbackDemo ? { isFallbackDemo: true } : {}),
        ...(data.fallbackReason ? { fallbackReason: data.fallbackReason } : {}),
      };
      loadRunIntoPanel(normalizedRun);
      await fetchRuns();
      onQuotaChange?.();
      onToast("success", "Draft plan generated. Review and approve to schedule.");
    } catch (err) {
      onToast(
        "error",
        err instanceof Error ? err.message : "Network error running agent.",
      );
    } finally {
      setGenerating(false);
    }
  }

  async function handleApprove() {
    if (!activeRun) return;

    if (!editName.trim() || !editSubject.trim() || !editBody.trim()) {
      setDraftError("Campaign name, subject, and body are required.");
      return;
    }
    if (editRecipients.length === 0) {
      setDraftError(
        "At least one valid recipient email is required before scheduling.",
      );
      return;
    }

    const delayNum = Number.parseInt(editDelayMs, 10);
    const limitNum = Number.parseInt(editHourlyLimit, 10);
    if (!Number.isFinite(delayNum) || delayNum < 0) {
      setDraftError("Delay must be 0 ms or greater.");
      return;
    }
    if (!Number.isFinite(limitNum) || limitNum < 1) {
      setDraftError("Hourly limit must be at least 1.");
      return;
    }

    setDraftError(undefined);
    setSubmittingDecision(true);

    try {
      const startIso =
        startAtLocal && !Number.isNaN(Date.parse(startAtLocal))
          ? new Date(startAtLocal).toISOString()
          : new Date().toISOString();

      const res = await fetch(`/api/agent/runs/${activeRun.id}/approve`, {
        method: "POST",
        headers: buildHeaders(true),
        credentials: "include",
        body: JSON.stringify({
          senderId: senderId || undefined,
          name: editName.trim(),
          subject: editSubject.trim(),
          body: editBody,
          recipients: editRecipients,
          startAt: startIso,
          delayMs: delayNum,
          hourlyLimit: limitNum,
        }),
      });

      const data = (await res.json()) as {
        run?: AgentRun;
        jobCount?: number;
        error?: string;
      };

      if (!res.ok || !data.run) {
        onToast("error", data.error || "Failed to approve and schedule run.");
        return;
      }

      setActiveRun(data.run);
      await fetchRuns();
      const jobCount = data.jobCount ?? editRecipients.length;
      onCampaignScheduled(jobCount);
    } catch {
      onToast("error", "Network error approving agent run.");
    } finally {
      setSubmittingDecision(false);
    }
  }

  async function handleReject() {
    if (!activeRun) return;
    setSubmittingDecision(true);

    try {
      const res = await fetch(`/api/agent/runs/${activeRun.id}/reject`, {
        method: "POST",
        headers: buildHeaders(),
        credentials: "include",
      });
      const data = (await res.json()) as { run?: AgentRun; error?: string };

      if (!res.ok || !data.run) {
        onToast("error", data.error || "Failed to reject agent run.");
        return;
      }

      setActiveRun(data.run);
      await fetchRuns();
      onToast("success", "Agent draft rejected.");
    } catch {
      onToast("error", "Network error rejecting agent run.");
    } finally {
      setSubmittingDecision(false);
    }
  }

  const isPending = activeRun?.status === "pending_approval";
  const activeTokens = activeRun
    ? activeRun.inputTokens + activeRun.outputTokens
    : 0;

  return (
    <div className="space-y-6">
      {/* Top 2-column split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Left Card: Campaign Brief & Leads Input */}
        <section className="rounded-xl border border-zinc-200 bg-white p-5">
          <div className="border-b border-zinc-200 pb-3">
            <h2 className="text-sm font-semibold text-zinc-950">
              Campaign Brief &amp; Leads Input
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Describe your target ICP and offer. Gemini plans copy and checks
              live Redis capacity before requesting approval.
            </p>
          </div>

          <form
            onSubmit={(e) => void handleGeneratePlan(e)}
            className="mt-4 space-y-4"
          >
            <div className="space-y-2">
              <Textarea
                id="agent-brief"
                label="Campaign Goal & ICP Brief"
                rows={4}
                placeholder="e.g., Pitch RelayOps to Indian Fintech CTOs struggling with SMTP rate limits and cold outreach deliverability."
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  if (promptError) setPromptError(undefined);
                }}
                error={promptError}
              />

              <div className="flex flex-wrap gap-1.5">
                {EXAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => {
                      setPrompt(sample);
                      setPromptError(undefined);
                    }}
                    className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-700">
                  Lead List (Optional CSV or Sample)
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setLeads(SAMPLE_TEST_LEADS);
                      setInvalidLeadsCount(0);
                      setCsvFileName("sample-fintech-leads.csv");
                    }}
                  >
                    Use 5 sample test leads
                  </Button>
                  {leads.length > 0 ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setLeads([]);
                        setInvalidLeadsCount(0);
                        setCsvFileName(null);
                        if (fileInputRef.current) fileInputRef.current.value = "";
                      }}
                    >
                      Clear
                    </Button>
                  ) : null}
                </div>
              </div>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`flex cursor-pointer items-center justify-between rounded-lg border border-dashed px-4 py-3 transition-colors ${
                  dragging
                    ? "border-blue-600 bg-blue-50/40"
                    : "border-zinc-300 bg-zinc-50 hover:border-zinc-400"
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600">
                    {csvFileName ? (
                      <FileSpreadsheet className="h-4 w-4" strokeWidth={1.75} />
                    ) : (
                      <Upload className="h-4 w-4" strokeWidth={1.75} />
                    )}
                  </div>
                  <div>
                    <p className="text-xs font-medium text-zinc-950">
                      {csvFileName
                        ? `${csvFileName} loaded`
                        : "Drop a .csv lead file or click to upload"}
                    </p>
                    <p className="font-mono text-[11px] tabular-nums text-zinc-500">
                      {leads.length} valid leads ready
                      {invalidLeadsCount > 0
                        ? ` · ${invalidLeadsCount} invalid skipped`
                        : ""}
                    </p>
                  </div>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleCsvFile(file);
                  }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="agent-sender"
                    className="block text-xs font-medium text-zinc-700"
                  >
                    Sender
                  </label>
                  {(() => {
                    const activeSender =
                      senders.find((s) => s.id === senderId) ?? senders[0];
                    const badge = getSenderModeBadge(activeSender, role);
                    return <Badge variant={badge.variant}>{badge.label}</Badge>;
                  })()}
                </div>
                <Select
                  id="agent-sender"
                  value={senderId}
                  onChange={(e) => setSenderId(e.target.value)}
                >
                  {senders.length === 0 ? (
                    <option value="">Default Sender</option>
                  ) : (
                    senders.map((sender) => (
                      <option key={sender.id} value={sender.id}>
                        {sender.name
                          ? `${sender.name} (${sender.email})`
                          : sender.email}
                      </option>
                    ))
                  )}
                </Select>
              </div>

              <Input
                id="agent-start-at"
                type="datetime-local"
                label="Start Time (Optional)"
                value={startAtLocal}
                onChange={(e) => setStartAtLocal(e.target.value)}
              />
            </div>

            <div className="flex justify-end border-t border-zinc-200 pt-4">
              <Button type="submit" variant="primary" disabled={generating}>
                {generating ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      strokeWidth={1.75}
                    />
                    Generating Plan...
                  </>
                ) : (
                  <>
                    <Bot className="h-4 w-4" strokeWidth={1.75} />
                    Generate Draft Plan
                  </>
                )}
              </Button>
            </div>
          </form>
        </section>

        {/* Right Card: Mandatory Human Approval Review Panel */}
        <section className="rounded-xl border border-zinc-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950">
                Human Approval Review Panel
              </h2>
              <p className="mt-0.5 text-xs text-zinc-500">
                Inspect tool outputs, capacity forecast, and edit copy before
                queuing.
              </p>
            </div>

            {activeRun ? (
              <div className="flex items-center gap-2">
                <Badge variant={statusToBadge(activeRun.status).variant}>
                  {activeRun.status === "pending_approval"
                    ? "Approval Required"
                    : statusToBadge(activeRun.status).label}
                </Badge>
                <span className="font-mono text-xs tabular-nums text-zinc-500">
                  {activeTokens.toLocaleString()} tokens ·{" "}
                  {formatCost(activeRun.estimatedCostUsd)}
                </span>
              </div>
            ) : null}
          </div>

          {!activeRun || !activeDraft ? (
            <div className="mt-4">
              <EmptyState
                icon={<ShieldAlert className="h-5 w-5" strokeWidth={1.75} />}
                title="Awaiting Campaign Brief"
                description="Submit a campaign brief to generate a reviewed draft. Nothing is ever sent without explicit approval."
              />
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {activeRun.isFallbackDemo ? (
                <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                  <Info
                    className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                    strokeWidth={1.75}
                  />
                  <div>
                    <p className="font-medium">
                      Cached Demo Output — Live demo AI quota reached
                    </p>
                    <p className="mt-0.5 text-[11px] text-amber-800">
                      You can still edit all fields below and click Approve &amp;
                      Schedule to run the real BullMQ sandbox queue.
                    </p>
                  </div>
                </div>
              ) : null}

              {/* Live Capacity Forecast Banner */}
              <div
                className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs ${
                  activeDraft.schedulePreview.willSpillOverNextHour
                    ? "border-amber-200 bg-amber-50 text-amber-800"
                    : "border-zinc-200 bg-zinc-50 text-zinc-700"
                }`}
              >
                <Clock
                  className="mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                />
                <div className="space-y-0.5">
                  <p className="font-medium">
                    <span className="font-mono tabular-nums">
                      {activeDraft.schedulePreview.totalRecipients}
                    </span>{" "}
                    leads ·{" "}
                    <span className="font-mono tabular-nums">
                      {activeDraft.schedulePreview.currentHourUsed}/
                      {activeDraft.schedulePreview.hourlyLimit}
                    </span>{" "}
                    used this hour ·{" "}
                    {activeDraft.schedulePreview.willSpillOverNextHour
                      ? "Spillover will defer overflow jobs to the next UTC hour"
                      : "0 spillover"}
                  </p>
                  <p className="font-mono text-[11px] tabular-nums opacity-80">
                    Est. finish:{" "}
                    {new Date(
                      activeDraft.schedulePreview.estimatedFinishIso,
                    ).toLocaleString()}
                  </p>
                </div>
              </div>

              {/* Collapsible Agent Tool Trace */}
              <div className="rounded-lg border border-zinc-200 bg-zinc-50">
                <button
                  type="button"
                  onClick={() => setTraceOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-100"
                >
                  <span className="flex items-center gap-1.5">
                    {traceOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                    ) : (
                      <ChevronRight
                        className="h-3.5 w-3.5"
                        strokeWidth={1.75}
                      />
                    )}
                    Agent Tool Trace ({activeRun.toolTrace.length} calls)
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {activeRun.model}
                  </span>
                </button>

                {traceOpen ? (
                  <div className="divide-y divide-zinc-200 border-t border-zinc-200 bg-white">
                    {activeRun.toolTrace.map((entry, idx) => {
                      const expanded = expandedToolIdx === idx;
                      return (
                        <div key={`${entry.toolName}-${idx}`} className="px-3.5 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedToolIdx(expanded ? null : idx)
                            }
                            className="flex w-full items-center justify-between text-left"
                          >
                            <span className="font-mono text-xs font-medium text-zinc-900">
                              {entry.toolName}
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                              {entry.durationMs} ms
                            </span>
                          </button>

                          {expanded ? (
                            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <pre className="overflow-x-auto rounded border border-zinc-200 bg-zinc-50 p-2 font-mono text-[11px] text-zinc-700">
                                {JSON.stringify(entry.args, null, 2)}
                              </pre>
                              <pre className="overflow-x-auto rounded border border-zinc-200 bg-zinc-50 p-2 font-mono text-[11px] text-zinc-700">
                                {JSON.stringify(entry.result, null, 2)}
                              </pre>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>

              {/* Editable Draft Fields */}
              <div className="space-y-3">
                <Input
                  id="draft-name"
                  label="Campaign Name"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  disabled={!isPending}
                />

                <Input
                  id="draft-subject"
                  label="Subject"
                  value={editSubject}
                  onChange={(e) => setEditSubject(e.target.value)}
                  disabled={!isPending}
                />

                <Textarea
                  id="draft-body"
                  label="Email Body"
                  rows={4}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  disabled={!isPending}
                />

                <div className="grid grid-cols-2 gap-3">
                  <Input
                    id="draft-delay"
                    type="number"
                    min={0}
                    label="Delay (ms)"
                    value={editDelayMs}
                    onChange={(e) => setEditDelayMs(e.target.value)}
                    disabled={!isPending}
                    className="font-mono tabular-nums"
                  />
                  <Input
                    id="draft-limit"
                    type="number"
                    min={1}
                    label="Hourly Limit"
                    value={editHourlyLimit}
                    onChange={(e) => setEditHourlyLimit(e.target.value)}
                    disabled={!isPending}
                    className="font-mono tabular-nums"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-700">
                      Recipients
                    </span>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">
                      {editRecipients.length} valid
                    </span>
                  </div>
                  {editRecipients.length > 0 ? (
                    <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-zinc-200 bg-zinc-50 p-2">
                      {editRecipients.map((email) => (
                        <span
                          key={email}
                          className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] text-zinc-700"
                        >
                          {email}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                      No recipients attached yet. Upload a CSV or click &ldquo;Use 5
                      sample test leads&rdquo; before generating a schedulable draft.
                    </p>
                  )}
                </div>

                {draftError ? (
                  <p className="text-xs text-rose-600">{draftError}</p>
                ) : null}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-4">
                <Button
                  variant="secondary"
                  onClick={() => void handleReject()}
                  disabled={!isPending || submittingDecision}
                >
                  Reject
                </Button>
                <Button
                  variant="primary"
                  onClick={() => void handleApprove()}
                  disabled={
                    !isPending ||
                    submittingDecision ||
                    editRecipients.length === 0
                  }
                >
                  {submittingDecision ? "Scheduling..." : "Approve & Schedule"}
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Bottom Card: Agent Runs Audit Log Table */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-950">
              Agent Runs Audit Log
            </h2>
            <p className="text-xs text-zinc-500">
              Click any pending campaign draft row to reload it into the
              approval panel.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchRuns()}
            disabled={runsLoading}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${runsLoading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            Refresh
          </Button>
        </div>

        {runsLoading && runs.length === 0 ? (
          <TableSkeleton rows={4} columns={5} />
        ) : runs.length === 0 ? (
          <EmptyState
            icon={<Bot className="h-5 w-5" strokeWidth={1.75} />}
            title="No agent runs recorded"
            description="Generate a campaign plan or classify a reply to populate the audit log."
          />
        ) : (
          <Table>
            <TableHead>
              <tr className="h-10">
                <TableHeaderCell>Timestamp</TableHeaderCell>
                <TableHeaderCell>Type</TableHeaderCell>
                <TableHeaderCell>Prompt / Brief</TableHeaderCell>
                <TableHeaderCell>Model</TableHeaderCell>
                <TableHeaderCell className="text-right">Tools</TableHeaderCell>
                <TableHeaderCell className="text-right">Tokens</TableHeaderCell>
                <TableHeaderCell className="text-right">Est. Cost</TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {runs.map((run) => {
                const badge = statusToBadge(run.status);
                const totalTokens = run.inputTokens + run.outputTokens;
                const clickable = run.runType === "prompt_to_campaign";

                return (
                  <TableRow
                    key={run.id}
                    onClick={() => {
                      if (clickable) loadRunIntoPanel(run);
                    }}
                    className={clickable ? "cursor-pointer" : ""}
                  >
                    <TableCell className="whitespace-nowrap font-mono text-xs tabular-nums text-zinc-600">
                      {formatRunTimestamp(run.createdAt)}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-zinc-700">
                      {run.runType}
                    </TableCell>
                    <TableCell className="max-w-[260px] truncate text-zinc-800">
                      {run.prompt}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-zinc-600">
                      {run.model}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-600">
                      {run.toolTrace.length}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-700">
                      {totalTokens.toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs tabular-nums text-zinc-700">
                      {formatCost(run.estimatedCostUsd)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
