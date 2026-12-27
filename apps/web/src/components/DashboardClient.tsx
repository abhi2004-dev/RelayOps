"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  HealthResponseSchema,
  type CampaignWithCounts,
  type DashboardStats,
  type EmailJob,
  type HealthResponse,
  type Sender,
} from "@relayops/shared";
import { AppShell, type AppShellUser, type NavSection } from "./AppShell";
import { CampaignAgentView } from "./CampaignAgentView";
import { CampaignsView } from "./CampaignsView";
import { ComposeCampaignModal } from "./ComposeCampaignModal";
import { EmailDetailDrawer } from "./EmailDetailDrawer";
import { EmailsView, type EmailTab } from "./EmailsView";
import { KpiStrip } from "./KpiStrip";
import { ReplyTriageView } from "./ReplyTriageView";
import { SlackIntegrationModal } from "./SlackIntegrationModal";
import { ToastContainer, type ToastItem } from "./ui/Toast";

export interface DashboardClientProps {
  user: AppShellUser;
  onSignOut: () => Promise<void>;
}

export function DashboardClient({ user, onSignOut }: DashboardClientProps) {
  const [resolvedUserId, setResolvedUserId] = useState<string | undefined>(
    user.id,
  );
  const [activeSection, setActiveSection] = useState<NavSection>("emails");
  const [activeTab, setActiveTab] = useState<EmailTab>("scheduled");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const [emails, setEmails] = useState<EmailJob[]>([]);
  const [emailsLoading, setEmailsLoading] = useState(true);

  const [campaigns, setCampaigns] = useState<CampaignWithCounts[]>([]);
  const [campaignsLoading, setCampaignsLoading] = useState(true);

  const [senders, setSenders] = useState<Sender[]>([]);

  const [selectedEmail, setSelectedEmail] = useState<EmailJob | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [slackOpen, setSlackOpen] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const syncedOnMount = useRef(false);

  const pushToast = useCallback(
    (variant: "success" | "error", message: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev, { id, variant, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 4500);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Ensure user is synced in Postgres even if initial OAuth sync missed transient API boot
  useEffect(() => {
    if (syncedOnMount.current || !user.email) return;
    syncedOnMount.current = true;

    if (resolvedUserId) return;

    fetch("/api/users/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: user.email,
        name: user.name ?? null,
      }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { user?: { id?: string } };
        if (data.user?.id) {
          setResolvedUserId(data.user.id);
        }
      })
      .catch(() => {
        // Non-fatal fallback; API routes fall back to default user if needed
      });
  }, [user.email, user.name, resolvedUserId]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const buildHeaders = useCallback((): Record<string, string> => {
    return resolvedUserId ? { "x-user-id": resolvedUserId } : {};
  }, [resolvedUserId]);

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data: unknown = await res.json();
      const parsed = HealthResponseSchema.safeParse(data);
      if (parsed.success) {
        setHealth(parsed.data);
        setHealthError(false);
      } else {
        setHealthError(true);
      }
    } catch {
      setHealthError(true);
    }
  }, []);

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetch("/api/stats", {
        headers: buildHeaders(),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as DashboardStats;
      setStats(data);
    } finally {
      setStatsLoading(false);
    }
  }, [buildHeaders]);

  const fetchEmails = useCallback(async () => {
    setEmailsLoading(true);
    try {
      const params = new URLSearchParams();
      if (activeTab !== "all") {
        params.set("status", activeTab);
      }
      if (debouncedQuery) {
        params.set("q", debouncedQuery);
      }
      params.set("limit", "50");
      params.set("offset", "0");

      const res = await fetch(`/api/emails?${params.toString()}`, {
        headers: buildHeaders(),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { emails: EmailJob[] };
      setEmails(data.emails ?? []);
    } finally {
      setEmailsLoading(false);
    }
  }, [activeTab, debouncedQuery, buildHeaders]);

  const fetchCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    try {
      const res = await fetch("/api/campaigns", {
        headers: buildHeaders(),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { campaigns: CampaignWithCounts[] };
      setCampaigns(data.campaigns ?? []);
    } finally {
      setCampaignsLoading(false);
    }
  }, [buildHeaders]);

  const fetchSenders = useCallback(async () => {
    try {
      const res = await fetch("/api/senders", {
        headers: buildHeaders(),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as { senders: Sender[] };
      setSenders(data.senders ?? []);
    } catch {
      // Non-fatal
    }
  }, [buildHeaders]);

  const refreshAll = useCallback(() => {
    void fetchHealth();
    void fetchStats();
    void fetchEmails();
    void fetchCampaigns();
    void fetchSenders();
  }, [fetchHealth, fetchStats, fetchEmails, fetchCampaigns, fetchSenders]);

  const handleCancelCampaign = useCallback(
    async (campaignId: string) => {
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/cancel`, {
          method: "POST",
          headers: buildHeaders(),
        });
        const data = (await res.json()) as {
          cancelledCount?: number;
          error?: string;
        };
        if (!res.ok) {
          pushToast("error", data.error || "Failed to cancel campaign.");
          return;
        }
        const count = data.cancelledCount ?? 0;
        pushToast(
          "success",
          `Cancelled ${count} remaining scheduled email${count === 1 ? "" : "s"}.`,
        );
        refreshAll();
      } catch {
        pushToast("error", "Network error while cancelling campaign.");
      }
    },
    [buildHeaders, pushToast, refreshAll],
  );

  useEffect(() => {
    void fetchHealth();
    void fetchStats();
    void fetchSenders();
  }, [fetchHealth, fetchStats, fetchSenders]);

  useEffect(() => {
    void fetchEmails();
  }, [fetchEmails]);

  useEffect(() => {
    void fetchCampaigns();
  }, [fetchCampaigns]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => {
      refreshAll();
    }, 10_000);
    return () => clearInterval(interval);
  }, [autoRefresh, refreshAll]);

  return (
    <AppShell
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      onOpenCompose={() => setComposeOpen(true)}
      onOpenSlack={() => setSlackOpen(true)}
      onSignOut={onSignOut}
      user={{ ...user, id: resolvedUserId }}
      health={health}
      healthError={healthError}
    >
      <div className="space-y-6">
        {activeSection === "emails" || activeSection === "campaigns" ? (
          <KpiStrip stats={stats} loading={statsLoading} />
        ) : null}

        {activeSection === "emails" ? (
          <EmailsView
            emails={emails}
            stats={stats}
            loading={emailsLoading}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            autoRefresh={autoRefresh}
            onToggleAutoRefresh={() => setAutoRefresh((prev) => !prev)}
            onRefresh={refreshAll}
            onSelectEmail={setSelectedEmail}
            onOpenCompose={() => setComposeOpen(true)}
          />
        ) : activeSection === "campaigns" ? (
          <CampaignsView
            campaigns={campaigns}
            loading={campaignsLoading}
            onRefresh={() => {
              void fetchCampaigns();
              void fetchStats();
            }}
            onOpenCompose={() => setComposeOpen(true)}
            onCancelCampaign={handleCancelCampaign}
          />
        ) : activeSection === "agent" ? (
          <CampaignAgentView
            senders={senders}
            userId={resolvedUserId}
            onCampaignScheduled={(jobCount) => {
              pushToast("success", `Campaign scheduled: ${jobCount} emails queued`);
              refreshAll();
            }}
            onToast={pushToast}
          />
        ) : (
          <ReplyTriageView userId={resolvedUserId} onToast={pushToast} />
        )}
      </div>

      <EmailDetailDrawer
        email={selectedEmail}
        onClose={() => setSelectedEmail(null)}
      />

      <ComposeCampaignModal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        senders={senders}
        userId={resolvedUserId}
        onCreated={(jobCount) => {
          pushToast("success", `Campaign scheduled: ${jobCount} emails queued`);
          refreshAll();
        }}
        onError={(msg) => pushToast("error", msg)}
      />

      <SlackIntegrationModal
        open={slackOpen}
        onClose={() => setSlackOpen(false)}
        userId={resolvedUserId}
        onSuccess={(msg) => pushToast("success", msg)}
        onError={(msg) => pushToast("error", msg)}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
