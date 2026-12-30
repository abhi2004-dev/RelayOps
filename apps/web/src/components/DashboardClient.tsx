"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import {
  HealthResponseSchema,
  type CampaignWithCounts,
  type DashboardStats,
  type EmailJob,
  type GuestQuotas,
  type GuestSessionStatus,
  type HealthResponse,
  type Sender,
  type UserRole,
} from "@relayops/shared";
import { AppShell, type AppShellUser, type NavSection } from "./AppShell";
import { CampaignAgentView } from "./CampaignAgentView";
import { CampaignsView } from "./CampaignsView";
import { ComposeCampaignModal } from "./ComposeCampaignModal";
import { EmailDetailDrawer } from "./EmailDetailDrawer";
import { EmailsView, type EmailTab } from "./EmailsView";
import { GuestBanner } from "./GuestBanner";
import { KpiStrip } from "./KpiStrip";
import { ReplyTriageView } from "./ReplyTriageView";
import { SlackIntegrationModal } from "./SlackIntegrationModal";
import { Button } from "./ui/Button";
import { ToastContainer, type ToastItem } from "./ui/Toast";

export interface DashboardClientProps {
  role?: UserRole;
  initialGuestSession?: GuestSessionStatus | null;
  user: AppShellUser;
  devToken?: string;
  onSignOut: () => Promise<void>;
  onReconnectGmail?: () => Promise<void>;
}

export function DashboardClient({
  role = "developer",
  initialGuestSession = null,
  user,
  devToken,
  onSignOut,
  onReconnectGmail,
}: DashboardClientProps) {
  const router = useRouter();
  const isGuest = role === "guest";

  const [resolvedUserId, setResolvedUserId] = useState<string | undefined>(
    user.id,
  );
  const [guestExpiresAt, setGuestExpiresAt] = useState<string>(
    initialGuestSession?.expiresAt ??
      new Date(Date.now() + 60 * 60_000).toISOString(),
  );
  const [guestQuotas, setGuestQuotas] = useState<GuestQuotas | null>(
    initialGuestSession?.quotas ?? null,
  );
  const [runningDemoBurst, setRunningDemoBurst] = useState(false);
  const [resettingDemo, setResettingDemo] = useState(false);
  const [exitingDemo, setExitingDemo] = useState(false);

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

  // Developer Mode only: sync user on mount if SSR missed transient API boot
  useEffect(() => {
    if (isGuest || syncedOnMount.current || !user.email) return;
    syncedOnMount.current = true;

    if (resolvedUserId || !devToken) return;

    fetch("/api/users/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-dev-token": devToken,
      },
      credentials: "include",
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
        // Non-fatal fallback
      });
  }, [isGuest, user.email, user.name, resolvedUserId, devToken]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const buildHeaders = useCallback((): Record<string, string> => {
    if (isGuest) return {};
    const headers: Record<string, string> = {};
    if (resolvedUserId) headers["x-user-id"] = resolvedUserId;
    if (devToken) headers["x-dev-token"] = devToken;
    return headers;
  }, [isGuest, resolvedUserId, devToken]);

  const handleSessionExpiredRedirect = useCallback(() => {
    if (isGuest) {
      router.push("/login");
      router.refresh();
    }
  }, [isGuest, router]);

  const fetchGuestMe = useCallback(async () => {
    if (!isGuest) return;
    try {
      const res = await fetch("/api/guest/me", {
        credentials: "include",
        cache: "no-store",
      });
      if (res.status === 401) {
        handleSessionExpiredRedirect();
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as GuestSessionStatus;
      if (data.expiresAt) setGuestExpiresAt(data.expiresAt);
      if (data.quotas) setGuestQuotas(data.quotas);
    } catch {
      // Non-fatal
    }
  }, [isGuest, handleSessionExpiredRedirect]);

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
        credentials: "include",
        cache: "no-store",
      });
      if (res.status === 401) {
        handleSessionExpiredRedirect();
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as DashboardStats;
      setStats(data);
    } finally {
      setStatsLoading(false);
    }
  }, [buildHeaders, handleSessionExpiredRedirect]);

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
        credentials: "include",
        cache: "no-store",
      });
      if (res.status === 401) {
        handleSessionExpiredRedirect();
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { emails: EmailJob[] };
      setEmails(data.emails ?? []);
    } finally {
      setEmailsLoading(false);
    }
  }, [activeTab, debouncedQuery, buildHeaders, handleSessionExpiredRedirect]);

  const fetchCampaigns = useCallback(async () => {
    setCampaignsLoading(true);
    try {
      const res = await fetch("/api/campaigns", {
        headers: buildHeaders(),
        credentials: "include",
        cache: "no-store",
      });
      if (res.status === 401) {
        handleSessionExpiredRedirect();
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { campaigns: CampaignWithCounts[] };
      setCampaigns(data.campaigns ?? []);
    } finally {
      setCampaignsLoading(false);
    }
  }, [buildHeaders, handleSessionExpiredRedirect]);

  const fetchSenders = useCallback(async () => {
    try {
      const res = await fetch("/api/senders", {
        headers: buildHeaders(),
        credentials: "include",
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
    if (isGuest) {
      void fetchGuestMe();
    }
  }, [
    fetchHealth,
    fetchStats,
    fetchEmails,
    fetchCampaigns,
    fetchSenders,
    isGuest,
    fetchGuestMe,
  ]);

  const handleCancelCampaign = useCallback(
    async (campaignId: string) => {
      try {
        const res = await fetch(`/api/campaigns/${campaignId}/cancel`, {
          method: "POST",
          headers: buildHeaders(),
          credentials: "include",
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

  const handleRunDemoBurst = useCallback(async () => {
    setRunningDemoBurst(true);
    try {
      const res = await fetch("/api/guest/demo-burst", {
        method: "POST",
        credentials: "include",
      });
      const data = (await res.json()) as { jobCount?: number; error?: string };
      if (!res.ok) {
        pushToast("error", data.error || "Unable to launch demo burst.");
        return;
      }
      pushToast(
        "success",
        `Queued ${data.jobCount ?? 12} sandbox emails (4 send immediately, 8 roll over in 60s).`,
      );
      setActiveSection("campaigns");
      refreshAll();
    } catch {
      pushToast("error", "Network error launching distributed demo.");
    } finally {
      setRunningDemoBurst(false);
    }
  }, [pushToast, refreshAll]);

  const handleResetDemo = useCallback(async () => {
    setResettingDemo(true);
    try {
      const res = await fetch("/api/guest/reset", {
        method: "POST",
        credentials: "include",
      });
      const data = (await res.json()) as {
        quotas?: GuestQuotas;
        error?: string;
      };
      if (!res.ok) {
        pushToast("error", data.error || "Failed to reset guest workspace.");
        return;
      }
      if (data.quotas) setGuestQuotas(data.quotas);
      pushToast("success", "Sandbox workspace reset to initial sample data.");
      refreshAll();
    } catch {
      pushToast("error", "Network error resetting sandbox.");
    } finally {
      setResettingDemo(false);
    }
  }, [pushToast, refreshAll]);

  const handleExitDemo = useCallback(async () => {
    setExitingDemo(true);
    try {
      await fetch("/api/auth/exit-guest", {
        method: "POST",
        credentials: "include",
      });
    } finally {
      router.push("/login");
      router.refresh();
    }
  }, [router]);

  useEffect(() => {
    void fetchHealth();
    void fetchStats();
    void fetchSenders();
    if (isGuest) void fetchGuestMe();
  }, [fetchHealth, fetchStats, fetchSenders, isGuest, fetchGuestMe]);

  useEffect(() => {
    void fetchEmails();
  }, [fetchEmails]);

  useEffect(() => {
    void fetchCampaigns();
  }, [fetchCampaigns]);

  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(
      () => {
        refreshAll();
      },
      isGuest ? 5_000 : 10_000,
    );
    return () => clearInterval(interval);
  }, [autoRefresh, refreshAll, isGuest]);

  const hasExpiredDeveloperOAuth =
    !isGuest &&
    senders.some(
      (s) => s.sendingMode === "gmail_oauth" && s.oauthStatus === "expired",
    );

  return (
    <AppShell
      role={role}
      activeSection={activeSection}
      onSelectSection={setActiveSection}
      onOpenCompose={() => setComposeOpen(true)}
      onOpenSlack={() => setSlackOpen(true)}
      onSignOut={onSignOut}
      onExitDemo={handleExitDemo}
      user={{ ...user, id: resolvedUserId }}
      health={health}
      healthError={healthError}
    >
      <div className="space-y-6">
        {isGuest ? (
          <GuestBanner
            expiresAt={guestExpiresAt}
            quotas={guestQuotas}
            runningBurst={runningDemoBurst}
            resetting={resettingDemo}
            exiting={exitingDemo}
            onRunDemoBurst={() => void handleRunDemoBurst()}
            onResetDemo={() => void handleResetDemo()}
            onExitDemo={() => void handleExitDemo()}
          />
        ) : null}

        {hasExpiredDeveloperOAuth ? (
          <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5 text-xs text-amber-900">
              <AlertTriangle
                className="h-4 w-4 shrink-0 text-amber-700"
                strokeWidth={1.75}
              />
              <span>
                Google OAuth refresh token expired (7-day Testing mode limit)
              </span>
            </div>
            {onReconnectGmail ? (
              <form action={onReconnectGmail}>
                <Button type="submit" variant="secondary" size="sm">
                  Reconnect Gmail
                </Button>
              </form>
            ) : null}
          </div>
        ) : null}

        {activeSection === "emails" || activeSection === "campaigns" ? (
          <KpiStrip stats={stats} loading={statsLoading} role={role} />
        ) : null}

        {activeSection === "emails" ? (
          <EmailsView
            role={role}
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
            role={role}
            senders={senders}
            userId={resolvedUserId}
            devToken={devToken}
            onQuotaChange={() => void fetchGuestMe()}
            onCampaignScheduled={(jobCount) => {
              pushToast("success", `Campaign scheduled: ${jobCount} emails queued`);
              refreshAll();
            }}
            onToast={pushToast}
          />
        ) : (
          <ReplyTriageView
            role={role}
            userId={resolvedUserId}
            devToken={devToken}
            onQuotaChange={() => void fetchGuestMe()}
            onToast={pushToast}
          />
        )}
      </div>

      <EmailDetailDrawer
        email={selectedEmail}
        role={role}
        userId={resolvedUserId}
        devToken={devToken}
        onClose={() => setSelectedEmail(null)}
      />

      <ComposeCampaignModal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        role={role}
        senders={senders}
        userId={resolvedUserId}
        devToken={devToken}
        onCreated={(jobCount) => {
          pushToast("success", `Campaign scheduled: ${jobCount} emails queued`);
          refreshAll();
        }}
        onError={(msg) => pushToast("error", msg)}
      />

      {!isGuest ? (
        <SlackIntegrationModal
          open={slackOpen}
          onClose={() => setSlackOpen(false)}
          userId={resolvedUserId}
          devToken={devToken}
          onSuccess={(msg) => pushToast("success", msg)}
          onError={(msg) => pushToast("error", msg)}
        />
      ) : null}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </AppShell>
  );
}
