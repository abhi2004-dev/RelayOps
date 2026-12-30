"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  Loader2,
  Send,
  ShieldCheck,
} from "lucide-react";
import type { GuestConfig } from "@relayops/shared";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: "light" | "dark" | "auto";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

export interface LoginClientProps {
  errorCode?: string;
  onGoogleSignIn: () => Promise<void>;
}

export function LoginClient({ errorCode, onGoogleSignIn }: LoginClientProps) {
  const router = useRouter();
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  const [config, setConfig] = useState<GuestConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [turnstileToken, setTurnstileToken] = useState<string>("");
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/guest/config", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as GuestConfig;
      })
      .then((data) => {
        if (!cancelled) {
          setConfig(
            data ?? {
              enabled: true,
              sessionTtlMinutes: 60,
              turnstileSiteKey: null,
            },
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setConfig({
            enabled: true,
            sessionTtlMinutes: 60,
            turnstileSiteKey: null,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setConfigLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const siteKey = config?.turnstileSiteKey;
    if (!siteKey || !config?.enabled) return;

    let cancelled = false;

    const renderWidget = () => {
      if (cancelled || !turnstileContainerRef.current || !window.turnstile) {
        return;
      }
      if (turnstileWidgetIdRef.current) {
        try {
          window.turnstile.remove(turnstileWidgetIdRef.current);
        } catch {
          // ignore
        }
      }
      turnstileWidgetIdRef.current = window.turnstile.render(
        turnstileContainerRef.current,
        {
          sitekey: siteKey,
          theme: "light",
          callback: (token: string) => {
            setTurnstileToken(token);
            setLaunchError(null);
          },
          "expired-callback": () => {
            setTurnstileToken("");
          },
          "error-callback": () => {
            setTurnstileToken("");
            setLaunchError("Human verification failed. Please retry.");
          },
        },
      );
    };

    if (window.turnstile) {
      renderWidget();
      return () => {
        cancelled = true;
      };
    }

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]',
    );
    if (existingScript) {
      existingScript.addEventListener("load", renderWidget);
      return () => {
        cancelled = true;
        existingScript.removeEventListener("load", renderWidget);
      };
    }

    const script = document.createElement("script");
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.addEventListener("load", renderWidget);
    document.head.appendChild(script);

    return () => {
      cancelled = true;
      script.removeEventListener("load", renderWidget);
    };
  }, [config]);

  async function handleLaunchDemo() {
    if (config?.turnstileSiteKey && !turnstileToken) {
      setLaunchError("Please complete the verification check first.");
      return;
    }

    setLaunching(true);
    setLaunchError(null);

    try {
      const res = await fetch("/api/guest/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });

      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setLaunchError(
          errBody.error || "Unable to start guest demo session. Please retry.",
        );
        if (config?.turnstileSiteKey && window.turnstile && turnstileWidgetIdRef.current) {
          setTurnstileToken("");
          window.turnstile.reset(turnstileWidgetIdRef.current);
        }
        return;
      }

      router.push("/");
      router.refresh();
    } catch {
      setLaunchError("Network error starting guest sandbox session.");
    } finally {
      setLaunching(false);
    }
  }

  const requiresTurnstile = Boolean(config?.turnstileSiteKey);
  const demoDisabled =
    configLoading ||
    launching ||
    config?.enabled === false ||
    (requiresTurnstile && !turnstileToken);

  return (
    <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-7 shadow-sm sm:p-8">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-900">
            <Send className="h-4 w-4" strokeWidth={1.75} />
          </div>
          <span className="text-base font-semibold tracking-tight text-zinc-950">
            RelayOps
          </span>
        </div>
        <span className="rounded-full border border-zinc-200 bg-zinc-100 px-2 py-0.5 font-mono text-[10px] font-medium text-zinc-600">
          SANDBOX READY
        </span>
      </div>

      {errorCode === "DevOnly" ? (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/80 p-3.5 text-xs leading-relaxed text-amber-900"
        >
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
            strokeWidth={1.75}
          />
          <span>
            This Google account is not authorized for Developer Mode. Click{" "}
            <strong className="font-semibold">Launch Interactive Demo</strong>{" "}
            below to explore the full sandbox.
          </span>
        </div>
      ) : null}

      {/* Primary Section: Interactive Guest Demo */}
      <section className="mt-6">
        <div className="flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-500">
          <ShieldCheck className="h-3.5 w-3.5 text-zinc-700" strokeWidth={1.75} />
          <span>Interactive Guest Sandbox</span>
        </div>
        <h1 className="mt-1.5 text-lg font-semibold tracking-tight text-zinc-950">
          Explore RelayOps Live
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-zinc-600">
          No sign-in or personal data required. Launches an isolated 60-minute
          workspace with real BullMQ queues, Redis rate limiting, AI agents, and
          a Virtual Sandbox Inbox.
        </p>

        {requiresTurnstile ? (
          <div className="mt-4 flex min-h-[68px] items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 p-2">
            <div ref={turnstileContainerRef} />
          </div>
        ) : null}

        {launchError ? (
          <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {launchError}
          </p>
        ) : null}

        <button
          type="button"
          onClick={() => void handleLaunchDemo()}
          disabled={demoDisabled}
          className="mt-5 flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 px-4 text-sm font-medium text-white transition-colors hover:bg-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {launching ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
              Provisioning Isolated Sandbox...
            </>
          ) : config?.enabled === false ? (
            "Interactive Demo Temporarily Disabled"
          ) : (
            <>
              <span>Launch Interactive Demo</span>
              <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
            </>
          )}
        </button>
      </section>

      {/* Divider */}
      <div className="my-6 flex items-center gap-3">
        <div className="h-px flex-1 bg-zinc-200" />
        <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-400">
          OR
        </span>
        <div className="h-px flex-1 bg-zinc-200" />
      </div>

      {/* Secondary Section: Developer Sign-In */}
      <section>
        <form action={onGoogleSignIn}>
          <button
            type="submit"
            className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-zinc-200 bg-white px-4 text-xs font-medium text-zinc-800 transition-colors hover:bg-zinc-50 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            <svg aria-hidden="true" className="h-3.5 w-3.5" viewBox="0 0 24 24">
              <path
                fill="currentColor"
                d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81Z"
              />
            </svg>
            Continue with Google (Developer)
          </button>
        </form>
        <p className="mt-2.5 text-center text-[11px] leading-relaxed text-zinc-500">
          Google authentication and live Gmail delivery are restricted to
          authorized developer accounts.
        </p>
      </section>
    </div>
  );
}
