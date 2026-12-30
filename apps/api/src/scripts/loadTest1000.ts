import type { CampaignWithCounts, EmailJob } from "@relayops/shared";
import { loadEnv } from "../lib/env";

loadEnv();

const POLL_INTERVAL_MS = 3000;
const MAX_POLL_WAIT_MS = 75_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const baseUrl = (
    process.env.TARGET_URL?.trim() || "https://relayops-app.duckdns.org"
  ).replace(/\/+$/, "");
  const burstCount = parsePositiveInt(process.env.BURST_COUNT, 1000);
  const hourlyLimit = parsePositiveInt(process.env.HOURLY_LIMIT, 25);
  const delayMs = Math.max(
    0,
    Number.parseInt(process.env.DELAY_MS ?? "200", 10) || 200,
  );

  const recipients = Array.from(
    { length: burstCount },
    (_, idx) => `burst${idx + 1}@loadtest.example.com`,
  );

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.USER_ID?.trim()) {
    headers["x-user-id"] = process.env.USER_ID.trim();
  }
  const internalSecret =
    process.env.NEXTAUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (internalSecret) {
    headers["x-internal-secret"] = internalSecret;
  } else if (process.env.BULL_BOARD_PASS?.trim()) {
    const basicUser = process.env.BULL_BOARD_USER?.trim() || "admin";
    const encoded = Buffer.from(
      `${basicUser}:${process.env.BULL_BOARD_PASS.trim()}`,
      "utf8",
    ).toString("base64");
    headers.Authorization = `Basic ${encoded}`;
  }

  const campaignName = `Burst Load Test ${burstCount} (${new Date().toISOString()})`;

  console.log(
    `Submitting ${burstCount}-email burst to ${baseUrl} (hourlyLimit=${hourlyLimit}, delayMs=${delayMs})...`,
  );

  const enqueueStart = Date.now();
  const createRes = await fetch(`${baseUrl}/api/campaigns`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...(process.env.SENDER_ID?.trim()
        ? { senderId: process.env.SENDER_ID.trim() }
        : {}),
      name: campaignName,
      subject: `RelayOps ${burstCount}-Email Burst Verification`,
      body: "Automated 1,000-email burst verification payload.",
      recipients,
      startAt: new Date().toISOString(),
      delayMs,
      hourlyLimit,
    }),
  });
  const enqueueLatencyMs = Date.now() - enqueueStart;

  if (!createRes.ok) {
    const errBody = await createRes.text();
    throw new Error(
      `POST /api/campaigns failed (${createRes.status}): ${errBody}`,
    );
  }

  const created = (await createRes.json()) as {
    campaign: { id: string };
    jobCount: number;
  };
  const campaignId = created.campaign.id;

  const pollDeadline = Date.now() + MAX_POLL_WAIT_MS;
  let latestCampaign: CampaignWithCounts | undefined;

  while (Date.now() < pollDeadline) {
    const listRes = await fetch(`${baseUrl}/api/campaigns`, { headers });
    if (listRes.ok) {
      const data = (await listRes.json()) as {
        campaigns: CampaignWithCounts[];
      };
      latestCampaign = data.campaigns.find((c) => c.id === campaignId);

      if (
        latestCampaign &&
        latestCampaign.counts.sent >= Math.min(hourlyLimit, burstCount) &&
        latestCampaign.counts.processing === 0
      ) {
        break;
      }
    }

    await sleep(POLL_INTERVAL_MS);
  }

  // Paginate sent emails to check for duplicate sends within this campaign
  const sentEmails: EmailJob[] = [];
  let offset = 0;
  const pageSize = 200;
  while (true) {
    const emailsRes = await fetch(
      `${baseUrl}/api/emails?status=sent&q=loadtest.example.com&limit=${pageSize}&offset=${offset}`,
      { headers },
    );
    if (!emailsRes.ok) break;
    const data = (await emailsRes.json()) as {
      emails: EmailJob[];
      total: number;
    };
    const matching = data.emails.filter((e) => e.campaignId === campaignId);
    sentEmails.push(...matching);

    if (data.emails.length < pageSize || offset + pageSize >= data.total) {
      break;
    }
    offset += pageSize;
  }

  const seenRecipients = new Set<string>();
  let duplicates = 0;
  for (const job of sentEmails) {
    const lower = job.recipient.toLowerCase();
    if (seenRecipients.has(lower)) {
      duplicates += 1;
    } else {
      seenRecipients.add(lower);
    }
  }

  const sent = latestCampaign?.counts.sent ?? sentEmails.length;
  const deferredScheduled =
    latestCampaign?.counts.scheduled ?? Math.max(0, burstCount - sent);
  const failed = latestCampaign?.counts.failed ?? 0;

  console.log("\n=== RelayOps Burst Benchmark Summary ===");
  console.log(`Campaign ID:        ${campaignId}`);
  console.log(`Enqueue Latency ms: ${enqueueLatencyMs}`);
  console.log(`Sent:               ${sent}`);
  console.log(`Deferred/Scheduled: ${deferredScheduled}`);
  console.log(`Failed:             ${failed}`);
  console.log(`Duplicates:         ${duplicates}`);

  if (failed > 0 || duplicates > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("Burst benchmark failed:", err);
  process.exit(1);
});
