"use client";

import { useEffect, useState } from "react";
import { Maximize2, X } from "lucide-react";

export interface ShowcaseItem {
  src: string;
  title: string;
  caption: string;
  category: string;
}

export const SHOWCASE_ITEMS: ShowcaseItem[] = [
  {
    src: "/showcase/dashboard-campaigns.png",
    title: "Campaigns & Delivery Telemetry",
    caption:
      "Live KPI strip, campaign progress bars, and inline Cancel Remaining kill-switch backed by Postgres aggregates and Redis rate counters.",
    category: "Control Plane",
  },
  {
    src: "/showcase/campaign-agent-approval.png",
    title: "Campaign Agent & Human Approval Gate",
    caption:
      "3-tool Gemini/Groq planning loop with live Redis capacity forecast, expandable tool trace, and mandatory pending_approval sign-off.",
    category: "Agentic AI",
  },
  {
    src: "/showcase/reply-triage.png",
    title: "Reply Triage & Confidence Gate",
    caption:
      "Structured JSON classification across 5 B2B reply classes with automatic < 75% confidence routing to human_review.",
    category: "Agentic AI",
  },
  {
    src: "/showcase/bull-board-burst.png",
    title: "Bull Board Queue Monitor (/admin/queues)",
    caption:
      "1,000-email burst capped at 25/hr: 25 delivered immediately while 975 overflow jobs sit safely in delayed for the next UTC hour.",
    category: "Queue & Rate Limit",
  },
  {
    src: "/showcase/proof-burst-and-redis-aof.png",
    title: "1,000-Email Burst & Redis AOF Restart Proof",
    caption:
      "730 ms transactional enqueue (~1,370 jobs/sec) and 975/975 pending jobs preserved across live docker compose restart redis.",
    category: "Chaos Proof",
  },
  {
    src: "/showcase/proof-chaos-and-metrics.png",
    title: "Worker Chaos Restart & Prometheus /metrics",
    caption:
      "10/10 delivery through mid-batch SIGTERM via sequential shutdown and 60s sweeper, alongside live cross-process Prometheus metrics.",
    category: "Observability",
  },
  {
    src: "/showcase/ci-evals-green.png",
    title: "GitHub Actions Reply Triage CI Eval",
    caption:
      "Automated 30-case golden evaluation gate blocking agent prompt regressions below 85% accuracy with JSON report artifacts.",
    category: "CI / Evals",
  },
];

export function ShowcaseGallery() {
  const [selected, setSelected] = useState<ShowcaseItem | null>(null);

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  return (
    <>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        {SHOWCASE_ITEMS.map((item) => (
          <figure
            key={item.src}
            className="group overflow-hidden rounded-xl border border-zinc-200 bg-white transition-colors hover:border-zinc-300"
          >
            <button
              type="button"
              onClick={() => setSelected(item)}
              className="relative block w-full overflow-hidden border-b border-zinc-200 bg-zinc-100 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              <img
                src={item.src}
                alt={item.title}
                loading="lazy"
                className="aspect-[16/10] w-full object-cover object-top transition-transform duration-200 group-hover:scale-[1.01]"
              />
              <span className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white/95 px-2 py-1 text-[11px] font-medium text-zinc-700 opacity-0 shadow-xs transition-opacity group-hover:opacity-100">
                <Maximize2 className="h-3 w-3" strokeWidth={1.75} />
                Zoom
              </span>
            </button>

            <figcaption className="p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-zinc-950">
                  {item.title}
                </h3>
                <span className="shrink-0 rounded-full border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600">
                  {item.category}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-600">
                {item.caption}
              </p>
            </figcaption>
          </figure>
        ))}
      </div>

      {selected ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={selected.title}
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 p-4 sm:p-6"
          onClick={() => setSelected(null)}
        >
          <div
            className="max-h-[92vh] w-full max-w-5xl overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-zinc-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-zinc-950">
                  {selected.title}
                </h3>
                <p className="mt-0.5 text-xs text-zinc-600">
                  {selected.caption}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label="Close lightbox"
                className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="max-h-[78vh] overflow-auto bg-zinc-100 p-3">
              <img
                src={selected.src}
                alt={selected.title}
                className="mx-auto h-auto max-w-full rounded-lg border border-zinc-200 bg-white"
              />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
