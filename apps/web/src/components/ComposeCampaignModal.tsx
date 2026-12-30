"use client";

import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { FileSpreadsheet, Upload } from "lucide-react";
import type { Sender, UserRole } from "@relayops/shared";
import {
  deduplicateEmails,
  parseManualRecipients,
  parseRecipientsCsv,
} from "@/lib/recipients";
import { getSenderModeBadge } from "@/lib/senderLabel";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Input, Select, Textarea } from "./ui/Input";
import { Modal } from "./ui/Modal";

export interface ComposeCampaignModalProps {
  open: boolean;
  onClose: () => void;
  role?: UserRole;
  senders: Sender[];
  userId?: string;
  devToken?: string;
  onCreated: (jobCount: number) => void;
  onError: (message: string) => void;
}

function getDefaultLocalDateTime(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 16);
}

export function ComposeCampaignModal({
  open,
  onClose,
  role = "developer",
  senders,
  userId,
  devToken,
  onCreated,
  onError,
}: ComposeCampaignModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState("");
  const [senderId, setSenderId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [manualText, setManualText] = useState("");
  const [csvEmails, setCsvEmails] = useState<string[]>([]);
  const [csvInvalidCount, setCsvInvalidCount] = useState(0);
  const [csvFileName, setCsvFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [startAtLocal, setStartAtLocal] = useState(getDefaultLocalDateTime);
  const [delayMs, setDelayMs] = useState("2000");
  const [hourlyLimit, setHourlyLimit] = useState("50");
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setStartAtLocal(getDefaultLocalDateTime());
    if (!senderId && senders.length > 0) {
      setSenderId(senders[0].id);
    }
  }, [open, senders, senderId]);

  const parsedManual = useMemo(
    () => parseManualRecipients(manualText),
    [manualText],
  );

  const mergedRecipients = useMemo(
    () => deduplicateEmails([...csvEmails, ...parsedManual.valid]),
    [csvEmails, parsedManual.valid],
  );

  const totalInvalidSkipped = csvInvalidCount + parsedManual.invalidCount;

  async function handleCsvFile(file: File) {
    try {
      const result = await parseRecipientsCsv(file);
      setCsvEmails(result.valid);
      setCsvInvalidCount(result.invalidCount);
      setCsvFileName(file.name);
      setFieldErrors((prev) => ({ ...prev, recipients: "" }));
    } catch {
      onError("Failed to parse CSV file. Ensure it is a valid UTF-8 CSV.");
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

  function resetForm() {
    setName("");
    setSubject("");
    setBody("");
    setManualText("");
    setCsvEmails([]);
    setCsvInvalidCount(0);
    setCsvFileName(null);
    setDelayMs("2000");
    setHourlyLimit("50");
    setFieldErrors({});
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();

    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = "Campaign name is required.";
    if (!subject.trim()) errors.subject = "Subject is required.";
    if (!body.trim()) errors.body = "Message body is required.";
    if (mergedRecipients.valid.length === 0) {
      errors.recipients = "Add at least one valid recipient email.";
    }

    const parsedStart = new Date(startAtLocal);
    if (!startAtLocal || Number.isNaN(parsedStart.getTime())) {
      errors.startAt = "Provide a valid start time.";
    }

    const parsedDelay = Number.parseInt(delayMs, 10);
    if (!Number.isFinite(parsedDelay) || parsedDelay < 0) {
      errors.delayMs = "Delay must be 0 ms or greater.";
    }

    const parsedLimit = Number.parseInt(hourlyLimit, 10);
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
      errors.hourlyLimit = "Hourly limit must be at least 1.";
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSubmitting(true);
    setFieldErrors({});

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (role !== "guest") {
        if (userId) headers["x-user-id"] = userId;
        if (devToken) headers["x-dev-token"] = devToken;
      }

      const response = await fetch("/api/campaigns", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({
          senderId: senderId || undefined,
          name: name.trim(),
          subject: subject.trim(),
          body,
          recipients: mergedRecipients.valid,
          startAt: parsedStart.toISOString(),
          delayMs: parsedDelay,
          hourlyLimit: parsedLimit,
        }),
      });

      const payload = (await response.json()) as {
        error?: string;
        jobCount?: number;
      };

      if (!response.ok) {
        onError(payload.error || "Failed to schedule campaign.");
        return;
      }

      const queuedCount = payload.jobCount ?? mergedRecipients.valid.length;
      resetForm();
      onCreated(queuedCount);
      onClose();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : "Network error scheduling campaign.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compose Campaign"
      description="Schedule rate-limited outbound delivery with CSV lead parsing."
      maxWidthClass="max-w-2xl"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            id="campaign-name"
            label="Campaign Name"
            placeholder="Q1 Partner Outreach"
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={fieldErrors.name}
          />

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="campaign-sender"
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
              id="campaign-sender"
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
        </div>

        <Input
          id="campaign-subject"
          label="Subject"
          placeholder="Quick question on your delivery pipeline"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          error={fieldErrors.subject}
        />

        <Textarea
          id="campaign-body"
          label="Body"
          rows={4}
          placeholder="Hi there,&#10;&#10;Writing to share..."
          value={body}
          onChange={(e) => setBody(e.target.value)}
          error={fieldErrors.body}
        />

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-zinc-700">
              Recipients (CSV Upload or Manual)
            </label>
            <span className="font-mono text-xs tabular-nums text-zinc-600">
              {mergedRecipients.valid.length} valid leads detected,{" "}
              {totalInvalidSkipped} invalid skipped
            </span>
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
                    ? `Loaded ${csvFileName}`
                    : "Drop a .csv lead file or click to browse"}
                </p>
                <p className="text-[11px] text-zinc-500">
                  Auto-detects email columns and deduplicates addresses client-side.
                </p>
              </div>
            </div>

            {csvFileName ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setCsvEmails([]);
                  setCsvInvalidCount(0);
                  setCsvFileName(null);
                  if (fileInputRef.current) fileInputRef.current.value = "";
                }}
              >
                Clear CSV
              </Button>
            ) : null}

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

          <Textarea
            id="campaign-recipients"
            rows={3}
            placeholder="Paste comma or newline-separated emails: alice@company.com, bob@company.com"
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            error={fieldErrors.recipients}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Input
            id="campaign-start"
            type="datetime-local"
            label="Start Time"
            value={startAtLocal}
            onChange={(e) => setStartAtLocal(e.target.value)}
            error={fieldErrors.startAt}
          />

          <Input
            id="campaign-delay"
            type="number"
            min={0}
            label="Delay Between Emails (ms)"
            value={delayMs}
            onChange={(e) => setDelayMs(e.target.value)}
            error={fieldErrors.delayMs}
            className="font-mono tabular-nums"
          />

          <Input
            id="campaign-limit"
            type="number"
            min={1}
            label="Per-Sender Hourly Limit"
            value={hourlyLimit}
            onChange={(e) => setHourlyLimit(e.target.value)}
            error={fieldErrors.hourlyLimit}
            className="font-mono tabular-nums"
          />
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 pt-4">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting
              ? "Scheduling..."
              : `Schedule ${mergedRecipients.valid.length || ""} Email${mergedRecipients.valid.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
