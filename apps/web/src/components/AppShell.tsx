"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Activity,
  BookOpen,
  Bot,
  ExternalLink,
  Layers,
  LogOut,
  Mail,
  Menu,
  MessageSquareCode,
  Plus,
  Send,
  Webhook,
  X,
} from "lucide-react";
import type { HealthResponse, UserRole } from "@relayops/shared";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";

export type NavSection = "emails" | "campaigns" | "agent" | "triage";

export interface AppShellUser {
  id?: string;
  name?: string | null;
  email?: string | null;
}

export interface AppShellProps {
  role?: UserRole;
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  onOpenCompose: () => void;
  onOpenSlack: () => void;
  onSignOut: () => Promise<void>;
  onExitDemo?: () => Promise<void>;
  user: AppShellUser;
  health: HealthResponse | null;
  healthError: boolean;
  children: ReactNode;
}

function getInitials(name?: string | null, email?: string | null): string {
  const source = (name || email || "U").trim();
  const parts = source.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function AppShell({
  role = "developer",
  activeSection,
  onSelectSection,
  onOpenCompose,
  onOpenSlack,
  onSignOut,
  onExitDemo,
  user,
  health,
  healthError,
  children,
}: AppShellProps) {
  const isGuest = role === "guest";
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const pageTitleMap: Record<NavSection, string> = {
    emails: "Overview / Emails",
    campaigns: "Campaigns",
    agent: "Campaign Agent",
    triage: "Reply Triage",
  };
  const pageTitle = pageTitleMap[activeSection];

  const isAllHealthy =
    !healthError &&
    health?.status === "ok" &&
    health.db === "up" &&
    health.redis === "up";

  const healthLabel = health
    ? `API: up · DB: ${health.db} · Redis: ${health.redis}`
    : healthError
      ? "API unreachable"
      : "Checking health";

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-zinc-50">
      <div>
        <div className="flex h-14 items-center justify-between border-b border-zinc-200 px-4">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-900">
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-950">
              RelayOps
            </span>
          </div>
          <Badge variant={isGuest ? "scheduled" : "neutral"} className="font-mono text-[10px]">
            {isGuest ? "SANDBOX" : "PROD"}
          </Badge>
        </div>

        <nav className="space-y-1 p-3" aria-label="Primary navigation">
          <button
            type="button"
            onClick={() => {
              onSelectSection("emails");
              setMobileNavOpen(false);
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeSection === "emails"
                ? "bg-white text-zinc-950 shadow-xs ring-1 ring-zinc-200"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950"
            }`}
          >
            <Mail className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            Overview / Emails
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectSection("campaigns");
              setMobileNavOpen(false);
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeSection === "campaigns"
                ? "bg-white text-zinc-950 shadow-xs ring-1 ring-zinc-200"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950"
            }`}
          >
            <Layers className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            Campaigns
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectSection("agent");
              setMobileNavOpen(false);
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeSection === "agent"
                ? "bg-white text-zinc-950 shadow-xs ring-1 ring-zinc-200"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950"
            }`}
          >
            <Bot className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            Campaign Agent
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectSection("triage");
              setMobileNavOpen(false);
            }}
            className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors ${
              activeSection === "triage"
                ? "bg-white text-zinc-950 shadow-xs ring-1 ring-zinc-200"
                : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950"
            }`}
          >
            <MessageSquareCode className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            Reply Triage
          </button>

          {!isGuest ? (
            <>
              <a
                href="/admin/queues"
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
              >
                <span className="flex items-center gap-2.5">
                  <Activity className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                  Queue Monitor
                </span>
                <ExternalLink className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
              </a>

              <button
                type="button"
                onClick={() => {
                  onOpenSlack();
                  setMobileNavOpen(false);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
              >
                <Webhook className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                Integrations
              </button>
            </>
          ) : null}

          <Link
            href="/about"
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-zinc-600 transition-colors hover:bg-zinc-100 hover:text-zinc-950"
          >
            <BookOpen className="h-4 w-4 shrink-0" strokeWidth={1.75} />
            About / Architecture
          </Link>
        </nav>
      </div>

      <div className="border-t border-zinc-200 p-3">
        <div className="rounded-lg border border-zinc-200 bg-white p-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-zinc-100 text-xs font-medium text-zinc-800">
              {getInitials(user.name, user.email)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium text-zinc-950">
                {isGuest ? "Guest Evaluator" : user.name || "Authenticated User"}
              </p>
              <p className="truncate font-mono text-[11px] text-zinc-500">
                {isGuest ? "Sandbox Session" : user.email || "—"}
              </p>
            </div>
          </div>

          {isGuest ? (
            <div className="mt-2.5">
              <button
                type="button"
                onClick={() => void onExitDemo?.()}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                Exit Demo
              </button>
            </div>
          ) : (
            <form action={onSignOut} className="mt-2.5">
              <button
                type="submit"
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <LogOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                Sign Out
              </button>
            </form>
          )}
        </div>

        <div className="mt-2.5 px-1 text-center">
          <Link
            href="/privacy"
            className="text-[11px] text-zinc-500 transition-colors hover:text-zinc-900"
          >
            Privacy Policy
          </Link>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-zinc-50">
      {/* Desktop fixed left sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[232px] border-r border-zinc-200 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over sidebar */}
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
        >
          <div
            className="fixed inset-0 bg-zinc-950/30"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-[232px] border-r border-zinc-200 bg-zinc-50">
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation"
              className="absolute right-2 top-3 rounded-md p-1 text-zinc-500 hover:bg-zinc-100 lg:hidden"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
            {sidebarContent}
          </aside>
        </div>
      ) : null}

      {/* Main content area */}
      <div className="lg:pl-[232px]">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-zinc-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="rounded-md p-1.5 text-zinc-600 hover:bg-zinc-100 lg:hidden"
            >
              <Menu className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <h1 className="text-sm font-semibold tracking-tight text-zinc-950">
              {pageTitle}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <div
              title={healthLabel}
              className="hidden items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-600 sm:inline-flex"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  health === null && !healthError
                    ? "bg-amber-400"
                    : isAllHealthy
                      ? "bg-emerald-500"
                      : "bg-rose-500"
                }`}
              />
              <span className="font-mono text-[11px] tabular-nums">
                {health === null && !healthError
                  ? "Checking"
                  : isAllHealthy
                    ? "API · DB · Redis"
                    : healthError
                      ? "API Down"
                      : `DB ${health?.db ?? "?"} · Redis ${health?.redis ?? "?"}`}
              </span>
            </div>

            <Button variant="primary" size="sm" onClick={onOpenCompose}>
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
              Compose Campaign
            </Button>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">{children}</main>
      </div>
    </div>
  );
}
