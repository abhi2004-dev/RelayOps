"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SlackConnection } from "@relayops/shared";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";
import { Modal } from "./ui/Modal";
import { Skeleton } from "./ui/Skeleton";

export interface SlackIntegrationModalProps {
  open: boolean;
  onClose: () => void;
  userId?: string;
  devToken?: string;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function SlackIntegrationModal({
  open,
  onClose,
  userId,
  devToken,
  onSuccess,
  onError,
}: SlackIntegrationModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [connection, setConnection] = useState<SlackConnection | null>(null);
  const [hasEnvFallback, setHasEnvFallback] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [channelName, setChannelName] = useState("");
  const [validationError, setValidationError] = useState<string | undefined>();

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setLoading(true);
    setValidationError(undefined);

    const headers: Record<string, string> = {};
    if (userId) headers["x-user-id"] = userId;
    if (devToken) headers["x-dev-token"] = devToken;

    fetch("/api/integrations/slack", { headers, cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json()) as {
          connection: SlackConnection | null;
          hasEnvFallback?: boolean;
        };
        if (cancelled) return;
        setConnection(data.connection ?? null);
        setHasEnvFallback(Boolean(data.hasEnvFallback));
        setWebhookUrl(data.connection?.webhookUrl ?? "");
        setChannelName(data.connection?.channelName ?? "");
      })
      .catch(() => {
        if (!cancelled) onError("Unable to load Slack webhook settings.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, userId, onError]);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    const trimmed = webhookUrl.trim();
    if (!trimmed.startsWith("https://hooks.slack.com/")) {
      setValidationError(
        "Webhook URL must start with https://hooks.slack.com/",
      );
      return;
    }

    setSaving(true);
    setValidationError(undefined);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (userId) headers["x-user-id"] = userId;
      if (devToken) headers["x-dev-token"] = devToken;

      const res = await fetch("/api/integrations/slack", {
        method: "POST",
        headers,
        body: JSON.stringify({
          webhookUrl: trimmed,
          channelName: channelName.trim() || null,
        }),
      });
      const data = (await res.json()) as {
        connection?: SlackConnection;
        error?: string;
      };

      if (!res.ok || !data.connection) {
        onError(data.error || "Failed to save Slack webhook.");
        return;
      }

      setConnection(data.connection);
      onSuccess("Slack webhook saved.");
    } catch {
      onError("Network error while saving Slack webhook.");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    try {
      const headers: Record<string, string> = {};
      if (userId) headers["x-user-id"] = userId;
      if (devToken) headers["x-dev-token"] = devToken;

      const res = await fetch("/api/integrations/slack/test", {
        method: "POST",
        headers,
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };

      if (!res.ok) {
        onError(data.error || "Slack test alert failed.");
        return;
      }

      onSuccess("Test alert sent to Slack.");
    } catch {
      onError("Network error sending Slack test alert.");
    } finally {
      setTesting(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const headers: Record<string, string> = {};
      if (userId) headers["x-user-id"] = userId;
      if (devToken) headers["x-dev-token"] = devToken;

      const res = await fetch("/api/integrations/slack", {
        method: "DELETE",
        headers,
      });

      if (!res.ok) {
        onError("Failed to disconnect Slack webhook.");
        return;
      }

      setConnection(null);
      setWebhookUrl("");
      setChannelName("");
      onSuccess("Slack webhook disconnected.");
    } catch {
      onError("Network error disconnecting Slack webhook.");
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Slack Rate-Limit Integration"
      description="Receive an alert once per hour window when a sender reaches its hourly quota."
      maxWidthClass="max-w-lg"
    >
      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <Input
            id="slack-webhook-url"
            label="Incoming Webhook URL"
            placeholder="https://hooks.slack.com/services/T000/B000/XXXX"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            error={validationError}
            className="font-mono text-xs"
          />

          <Input
            id="slack-channel"
            label="Channel Label (Optional)"
            placeholder="#ops-alerts"
            value={channelName}
            onChange={(e) => setChannelName(e.target.value)}
          />

          {!connection && hasEnvFallback ? (
            <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
              Environment fallback <code className="font-mono">SLACK_WEBHOOK_URL</code>{" "}
              is active until a custom webhook is saved.
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-4">
            <div className="flex items-center gap-2">
              {connection ? (
                <Button
                  variant="danger"
                  size="sm"
                  onClick={() => void handleDisconnect()}
                  disabled={disconnecting}
                >
                  {disconnecting ? "Disconnecting..." : "Disconnect"}
                </Button>
              ) : null}

              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleTest()}
                disabled={testing || (!connection && !hasEnvFallback)}
              >
                {testing ? "Sending..." : "Send Test Alert"}
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={onClose}>
                Close
              </Button>
              <Button type="submit" variant="primary" size="sm" disabled={saving}>
                {saving ? "Saving..." : "Save"}
              </Button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
