import type Redis from "ioredis";
import { z } from "zod";
import type {
  AgentCampaignDraft,
  AgentLead,
  AgentToolTraceEntry,
  ReplyTriageResult,
} from "@relayops/shared";
import { getRateLimitWindowInfo } from "../queue/rateLimiter";

export const GUEST_FALLBACK_REASON =
  "Live demo AI quota reached — showing cached example";

const GUEST_TRI_QUOTA_LUA = `
local sKey = KEYS[1]
local iKey = KEYS[2]
local gKey = KEYS[3]

local sLimit = tonumber(ARGV[1])
local iLimit = tonumber(ARGV[2])
local gLimit = tonumber(ARGV[3])
local sTtl = tonumber(ARGV[4])
local dTtl = tonumber(ARGV[5])

local sCur = tonumber(redis.call('GET', sKey) or '0')
if sCur >= sLimit then
  return {0, 'session'}
end

local iCur = tonumber(redis.call('GET', iKey) or '0')
if iCur >= iLimit then
  return {0, 'ip'}
end

local gCur = tonumber(redis.call('GET', gKey) or '0')
if gCur >= gLimit then
  return {0, 'global'}
end

local sNew = redis.call('INCR', sKey)
if sNew == 1 then redis.call('EXPIRE', sKey, sTtl) end

local iNew = redis.call('INCR', iKey)
if iNew == 1 then redis.call('EXPIRE', iKey, dTtl) end

local gNew = redis.call('INCR', gKey)
if gNew == 1 then redis.call('EXPIRE', gKey, dTtl) end

return {1, 'ok'}
`;

const EmailSchema = z.string().trim().email();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function formatUtcDayKey(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

export async function consumeGuestAiQuota(
  redis: Pick<Redis, "eval">,
  params: {
    userId: string;
    ip: string;
    kind: "plan" | "triage";
  },
): Promise<{ allowed: boolean; reason: string }> {
  const dayBucket = formatUtcDayKey();
  const sessionKey = `guest:quota:${params.userId}:${params.kind}`;
  const sessionLimit = params.kind === "plan" ? 3 : 5;
  const ipKey = `guest:ip:ai:${params.ip}:${dayBucket}`;
  const ipLimit = 10;
  const globalKey = `guest:global:ai:${dayBucket}`;
  const globalLimit = parsePositiveInt(
    process.env.GUEST_GLOBAL_AI_DAILY_CAP,
    100,
  );

  const raw = (await redis.eval(
    GUEST_TRI_QUOTA_LUA,
    3,
    sessionKey,
    ipKey,
    globalKey,
    sessionLimit,
    ipLimit,
    globalLimit,
    86_400,
    172_800,
  )) as [number | string, string];

  return {
    allowed: Number(raw[0]) === 1,
    reason: String(raw[1] ?? "session"),
  };
}

export async function buildFallbackCampaignPlan(
  redis: Pick<Redis, "get">,
  params: {
    prompt: string;
    leads: AgentLead[];
    senderId: string;
    startAtIso: string;
    maxRecipients: number;
    windowSeconds: number;
  },
): Promise<{ draft: AgentCampaignDraft; toolTrace: AgentToolTraceEntry[] }> {
  const seen = new Set<string>();
  const validEmails: string[] = [];
  let skipped = 0;

  for (const item of params.leads) {
    const email = (typeof item === "string" ? item : item.email).trim();
    if (!email || !EmailSchema.safeParse(email).success) {
      skipped += 1;
      continue;
    }
    const lower = email.toLowerCase();
    if (seen.has(lower)) {
      skipped += 1;
      continue;
    }
    if (validEmails.length >= params.maxRecipients) {
      skipped += 1;
      continue;
    }
    seen.add(lower);
    validEmails.push(email);
  }

  const startMs = Date.parse(params.startAtIso) || Date.now();
  const delayMs = 1500;
  const hourlyLimit = 10;
  const { windowKey, nextHourStartMs } = getRateLimitWindowInfo(
    params.senderId,
    startMs,
    params.windowSeconds,
  );

  let currentUsed = 0;
  try {
    const raw = await redis.get(windowKey);
    currentUsed = raw ? Number(raw) || 0 : 0;
  } catch {
    currentUsed = 0;
  }

  const remaining = Math.max(0, hourlyLimit - currentUsed);
  const willSpillOverNextHour = validEmails.length > remaining;
  const estimatedFinishMs = willSpillOverNextHour
    ? nextHourStartMs + Math.max(0, validEmails.length - remaining - 1) * delayMs
    : startMs + Math.max(0, validEmails.length - 1) * delayMs;

  const schedulePreview = {
    totalRecipients: validEmails.length,
    currentHourUsed: currentUsed,
    hourlyLimit,
    willSpillOverNextHour,
    estimatedFinishIso: new Date(estimatedFinishMs).toISOString(),
  };

  const warnings: string[] = [GUEST_FALLBACK_REASON];
  if (skipped > 0) {
    warnings.push(`${skipped} invalid, duplicate, or over-cap leads skipped.`);
  }

  const trimmedTopic = params.prompt.trim().slice(0, 80);

  const draft: AgentCampaignDraft = {
    campaignName: `Sandbox Demo: ${trimmedTopic || "Engineering Outreach"}`,
    icpSummary:
      "VP Engineering & CTO decision-makers evaluating crash-safe, rate-limited outbound execution.",
    subject: "Eliminating brittle email cron jobs with deterministic execution",
    body: `Hi there,\n\nSharing a brief overview based on your focus (${trimmedTopic || "reliable outbound delivery"}).\n\nRelayOps runs campaigns inside PostgreSQL transactions paired with BullMQ delayed jobs and an atomic Redis Lua limiter so rate-limit spillovers never drop or double-send.\n\nHappy to share architecture notes if helpful.\n\nBest,\nRelayOps Demo`,
    recommendedDelayMs: delayMs,
    recommendedHourlyLimit: hourlyLimit,
    recipients: validEmails,
    samplePersonalizations: validEmails.slice(0, 3).map((email) => ({
      email,
      opener: `Reaching out to ${email.split("@")[0]} regarding crash-safe campaign execution.`,
    })),
    warnings,
    schedulePreview,
  };

  const toolTrace: AgentToolTraceEntry[] = [
    {
      toolName: "define_icp_and_strategy",
      args: {
        targetRole: "VP Engineering / CTO",
        industry: "B2B SaaS & Fintech",
        painPoint: "Cron race conditions & rate-limit exhaustion",
        tone: "concise, technical, consultative",
      },
      result: {
        normalizedIcp: draft.icpSummary,
        recommendedDelayMs: delayMs,
        recommendedHourlyLimit: hourlyLimit,
      },
      durationMs: 2,
    },
    {
      toolName: "validate_and_normalize_leads",
      args: { leadCount: params.leads.length },
      result: {
        validEmails,
        skippedCount: skipped,
        warnings,
      },
      durationMs: 1,
    },
    {
      toolName: "preview_schedule_capacity",
      args: {
        recipientCount: validEmails.length,
        delayMs,
        hourlyLimit,
        senderId: params.senderId,
      },
      result: schedulePreview,
      durationMs: 3,
    },
  ];

  return { draft, toolTrace };
}

export function buildFallbackReplyTriage(
  replyText: string,
): ReplyTriageResult {
  const lower = replyText.toLowerCase();

  if (
    /unsubscribe|remove me|stop emailing|opt out|take me off|gdpr|do not contact/.test(
      lower,
    )
  ) {
    return {
      label: "unsubscribe",
      confidence: 0.96,
      recommendedAction: "suppress_permanently",
      reasoning:
        "Cached fallback classification: explicit opt-out phrasing detected.",
    };
  }

  if (
    /out of office|automatic reply|auto-reply|on leave|vacation|away until|return on/.test(
      lower,
    )
  ) {
    return {
      label: "out_of_office",
      confidence: 0.93,
      recommendedAction: "reschedule_later",
      reasoning:
        "Cached fallback classification: auto-responder or out-of-office return notice detected.",
    };
  }

  if (
    /wrong person|not my department|reach out to|no longer at|left the company|forward(?:ed|ing) to/.test(
      lower,
    )
  ) {
    return {
      label: "wrong_person",
      confidence: 0.88,
      recommendedAction: "human_review",
      reasoning:
        "Cached fallback classification: contact redirected or left the organization.",
    };
  }

  if (
    /pricing|demo|schedule|book|15 min|call|interested|send over|learn more/.test(
      lower,
    )
  ) {
    return {
      label: "interested",
      confidence: 0.91,
      recommendedAction: "notify_slack_and_pause",
      reasoning:
        "Cached fallback classification: buyer expressed interest in pricing or a follow-up call.",
    };
  }

  if (
    /not interested|no thanks|not a priority|built in-house|already have|pass for now/.test(
      lower,
    )
  ) {
    return {
      label: "not_interested",
      confidence: 0.89,
      recommendedAction: "pause_sequence",
      reasoning:
        "Cached fallback classification: prospect politely declined or noted lack of current priority.",
    };
  }

  return {
    label: "not_interested",
    confidence: 0.68,
    recommendedAction: "human_review",
    reasoning:
      "Cached fallback classification: ambiguous intent routed to human review (< 75% confidence).",
  };
}
