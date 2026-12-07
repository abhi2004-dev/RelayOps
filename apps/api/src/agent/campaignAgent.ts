import {
  Type,
  type Content,
  type FunctionDeclaration,
} from "@google/genai";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { z } from "zod";
import {
  AgentCampaignDraftSchema,
  type AgentCampaignDraft,
  type AgentLead,
  type AgentPlanRequest,
  type AgentRun,
  type AgentToolTraceEntry,
} from "@relayops/shared";
import { mapAgentRunRow, type AgentRunRow } from "../db/mappers";
import { getRateLimitWindowInfo } from "../queue/rateLimiter";
import {
  createGeminiClient,
  estimateGeminiCostUsd,
  getGeminiFallbackModel,
  getGeminiModel,
  AgentQuotaExceededError,
  type GenerateContentFn,
} from "./gemini";
import { callWithGeminiRetry } from "./geminiRetry";

const MAX_TOOL_TURNS = 5;
const HOUR_MS = 3_600_000;
const EmailSchema = z.string().trim().email();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

function extractLeadEmail(lead: AgentLead): string {
  return typeof lead === "string" ? lead.trim() : lead.email.trim();
}

function normalizeLeads(
  rawLeads: unknown[],
  maxRecipients: number,
): { validEmails: string[]; skippedCount: number; warnings: string[] } {
  const seen = new Set<string>();
  const validEmails: string[] = [];
  let skippedCount = 0;
  const warnings: string[] = [];
  let truncatedByCap = 0;

  for (const item of rawLeads) {
    const candidate =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object" && "email" in item
          ? String((item as { email?: unknown }).email ?? "").trim()
          : "";

    if (!candidate || !EmailSchema.safeParse(candidate).success) {
      skippedCount += 1;
      continue;
    }

    const lower = candidate.toLowerCase();
    if (seen.has(lower)) {
      skippedCount += 1;
      continue;
    }

    if (validEmails.length >= maxRecipients) {
      truncatedByCap += 1;
      skippedCount += 1;
      continue;
    }

    seen.add(lower);
    validEmails.push(candidate);
  }

  if (truncatedByCap > 0) {
    warnings.push(
      `Lead list capped at MAX_AGENT_RECIPIENTS (${maxRecipients}); ${truncatedByCap} additional leads were excluded.`,
    );
  }
  if (skippedCount > truncatedByCap) {
    warnings.push(
      `${skippedCount - truncatedByCap} invalid or duplicate lead entries were skipped.`,
    );
  }

  return { validEmails, skippedCount, warnings };
}

const TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: "define_icp_and_strategy",
    description:
      "Normalizes target ICP, outreach tone, and recommended pacing parameters based on the user's campaign goal.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetRole: { type: Type.STRING },
        industry: { type: Type.STRING },
        painPoint: { type: Type.STRING },
        tone: { type: Type.STRING },
      },
      required: ["targetRole", "industry", "painPoint", "tone"],
    },
  },
  {
    name: "validate_and_normalize_leads",
    description:
      "Validates email syntax, deduplicates leads, and enforces the MAX_AGENT_RECIPIENTS guardrail.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        leads: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Array of raw lead email strings to validate and normalize.",
        },
      },
      required: ["leads"],
    },
  },
  {
    name: "preview_schedule_capacity",
    description:
      "Inspects live Redis hourly quota usage for the sender and estimates overflow and completion time.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        recipientCount: { type: Type.INTEGER },
        delayMs: { type: Type.INTEGER },
        hourlyLimit: { type: Type.INTEGER },
        senderId: { type: Type.STRING },
      },
      required: ["recipientCount", "delayMs", "hourlyLimit", "senderId"],
    },
  },
];

export interface CampaignAgentDeps {
  pool: Pool;
  redis: Pick<Redis, "get">;
  generateContent?: GenerateContentFn;
  sleep?: (ms: number) => Promise<void>;
}

export async function planCampaignWithAgent(
  deps: CampaignAgentDeps,
  params: {
    userId: string;
    senderId: string;
    senderEmail: string;
    request: AgentPlanRequest;
  },
): Promise<{ run: AgentRun; draft: AgentCampaignDraft }> {
  const maxRecipients = parsePositiveInt(process.env.MAX_AGENT_RECIPIENTS, 50);
  const maxDailyTokens = parsePositiveInt(
    process.env.MAX_DAILY_AGENT_TOKENS,
    200_000,
  );

  // 1. Enforce per-user 24h token budget before making any LLM call
  const tokenBudgetRes = await deps.pool.query<{ used_tokens: number }>(
    `SELECT COALESCE(SUM(input_tokens + output_tokens), 0)::int AS used_tokens
     FROM agent_runs
     WHERE user_id = $1
       AND created_at >= NOW() - INTERVAL '24 hours'`,
    [params.userId],
  );
  const usedTokens = Number(tokenBudgetRes.rows[0]?.used_tokens ?? 0);
  if (usedTokens >= maxDailyTokens) {
    throw new AgentQuotaExceededError(usedTokens, maxDailyTokens);
  }

  const models = [
    getGeminiModel(),
    getGeminiFallbackModel(),
    "gemini-3.5-flash-lite",
  ];
  let model = models[0];
  const generateContent: GenerateContentFn =
    deps.generateContent ??
    ((req) => createGeminiClient().models.generateContent(req));

  const startAtIso = params.request.startAt ?? new Date().toISOString();
  const startAtMs = Date.parse(startAtIso);
  const requestLeadStrings = params.request.leads.map(extractLeadEmail);

  const toolTrace: AgentToolTraceEntry[] = [];
  let inputTokens = 0;
  let outputTokens = 0;

  let latestValidEmails = normalizeLeads(requestLeadStrings, maxRecipients).validEmails;
  let latestWarnings: string[] = [];
  let latestPreview: AgentCampaignDraft["schedulePreview"] = {
    totalRecipients: latestValidEmails.length,
    currentHourUsed: 0,
    hourlyLimit: 50,
    willSpillOverNextHour: false,
    estimatedFinishIso: startAtIso,
  };

  async function executeTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const started = Date.now();
    let result: Record<string, unknown>;

    if (toolName === "define_icp_and_strategy") {
      const targetRole = String(args.targetRole ?? "Decision Makers").trim();
      const industry = String(args.industry ?? "B2B SaaS").trim();
      const painPoint = String(
        args.painPoint ?? "outbound reliability and deliverability",
      ).trim();
      const tone = String(args.tone ?? "direct, concise, consultative").trim();

      result = {
        normalizedIcp: `${targetRole} at ${industry} organizations dealing with ${painPoint}`,
        tone,
        recommendedDelayMs: 2000,
        recommendedHourlyLimit: 50,
        rules: [
          "Keep email under 120 words with a single clear CTA",
          "Avoid spam trigger phrasing or excessive exclamation marks",
        ],
      };
    } else if (toolName === "validate_and_normalize_leads") {
      const argLeads = Array.isArray(args.leads) ? args.leads : [];
      const sourceLeads =
        argLeads.length > 0 ? argLeads : requestLeadStrings;
      const normalized = normalizeLeads(sourceLeads, maxRecipients);
      latestValidEmails = normalized.validEmails;
      latestWarnings = normalized.warnings;
      result = normalized;
    } else if (toolName === "preview_schedule_capacity") {
      const recipientCount = Math.max(
        0,
        Number(args.recipientCount ?? latestValidEmails.length) || 0,
      );
      const delayMs = Math.max(0, Number(args.delayMs ?? 2000) || 0);
      const hourlyLimit = Math.max(1, Number(args.hourlyLimit ?? 50) || 50);
      const senderId =
        typeof args.senderId === "string" && args.senderId.trim() !== ""
          ? args.senderId.trim()
          : params.senderId;

      const { windowKey, nextHourStartMs } = getRateLimitWindowInfo(
        senderId,
        startAtMs,
      );
      let currentHourUsed = 0;
      try {
        const raw = await deps.redis.get(windowKey);
        currentHourUsed = raw ? Number(raw) || 0 : 0;
      } catch {
        currentHourUsed = 0;
      }

      const remainingThisHour = Math.max(0, hourlyLimit - currentHourUsed);
      const willSpillOverNextHour = recipientCount > remainingThisHour;

      let estimatedFinishMs = startAtMs + Math.max(0, recipientCount - 1) * delayMs;
      if (willSpillOverNextHour) {
        const overflowCount = recipientCount - remainingThisHour;
        const extraHours = Math.floor((overflowCount - 1) / hourlyLimit);
        const remainderInFinalHour = ((overflowCount - 1) % hourlyLimit);
        estimatedFinishMs =
          nextHourStartMs +
          extraHours * HOUR_MS +
          remainderInFinalHour * delayMs;
      }

      latestPreview = {
        totalRecipients: recipientCount,
        currentHourUsed,
        hourlyLimit,
        willSpillOverNextHour,
        estimatedFinishIso: new Date(estimatedFinishMs).toISOString(),
      };
      result = latestPreview;
    } else {
      result = { error: `Unknown tool: ${toolName}` };
    }

    toolTrace.push({
      toolName,
      args,
      result,
      durationMs: Date.now() - started,
    });
    return result;
  }

  const systemInstruction = `You are RelayOps Campaign Planner.
Always use the three tools in order when planning:
1) define_icp_and_strategy
2) validate_and_normalize_leads
3) preview_schedule_capacity

After calling the tools, respond ONLY with a valid JSON object matching this exact structure:
{
  "campaignName": string,
  "icpSummary": string,
  "subject": string,
  "body": string,
  "recommendedDelayMs": number,
  "recommendedHourlyLimit": number,
  "recipients": string[],
  "samplePersonalizations": [{ "email": string, "opener": string }],
  "warnings": string[],
  "schedulePreview": {
    "totalRecipients": number,
    "currentHourUsed": number,
    "hourlyLimit": number,
    "willSpillOverNextHour": boolean,
    "estimatedFinishIso": string
  }
}`;

  const contents: Content[] = [
    {
      role: "user",
      parts: [
        {
          text: JSON.stringify({
            prompt: params.request.prompt,
            senderId: params.senderId,
            senderEmail: params.senderEmail,
            startAt: startAtIso,
            maxRecipients,
            leads: requestLeadStrings,
          }),
        },
      ],
    },
  ];

  let rawDraftText = "";

  for (let turn = 0; turn < MAX_TOOL_TURNS; turn += 1) {
    const response = await callWithGeminiRetry(
      async (candidateModel) => {
        model = candidateModel;
        return generateContent({
          model: candidateModel,
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
          },
        });
      },
      { models, sleep: deps.sleep },
    );

    inputTokens += response.usageMetadata?.promptTokenCount ?? 0;
    outputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;

    const functionCalls = response.functionCalls;
    if (functionCalls && functionCalls.length > 0) {
      const modelContent = response.candidates?.[0]?.content ?? {
        role: "model",
        parts: functionCalls.map((fc) => ({ functionCall: fc })),
      };
      contents.push(modelContent);

      const functionResponses = [];
      for (const fc of functionCalls) {
        const fnName = fc.name ?? "unknown";
        const fnArgs = (fc.args ?? {}) as Record<string, unknown>;
        const output = await executeTool(fnName, fnArgs);
        functionResponses.push({
          functionResponse: {
            id: fc.id,
            name: fnName,
            response: { output },
          },
        });
      }

      contents.push({
        role: "user",
        parts: functionResponses,
      });
      continue;
    }

    rawDraftText = response.text ?? "";
    break;
  }

  // If max tool turns elapsed without final text, request JSON summary explicitly
  if (!rawDraftText.trim()) {
    const summaryResponse = await callWithGeminiRetry(
      async (candidateModel) => {
        model = candidateModel;
        return generateContent({
          model: candidateModel,
          contents: [
            ...contents,
            {
              role: "user",
              parts: [
                {
                  text: "Return the final campaign draft JSON object now matching all required fields.",
                },
              ],
            },
          ],
          config: {
            systemInstruction,
            responseMimeType: "application/json",
          },
        });
      },
      { models, sleep: deps.sleep },
    );
    inputTokens += summaryResponse.usageMetadata?.promptTokenCount ?? 0;
    outputTokens += summaryResponse.usageMetadata?.candidatesTokenCount ?? 0;
    rawDraftText = summaryResponse.text ?? "";
  }

  function tryParseDraft(rawText: string): {
    ok: true;
    data: AgentCampaignDraft;
  } | { ok: false; error: string } {
    try {
      const parsedJson: unknown = JSON.parse(stripJsonCodeFence(rawText));
      const validated = AgentCampaignDraftSchema.safeParse(parsedJson);
      if (validated.success) {
        return { ok: true, data: validated.data };
      }
      return { ok: false, error: JSON.stringify(validated.error.flatten()) };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Invalid JSON",
      };
    }
  }

  let draftResult = tryParseDraft(rawDraftText);

  // 1 automatic repair retry if JSON / Zod validation fails
  if (!draftResult.ok) {
    const validationError = draftResult.error;
    const repairResponse = await callWithGeminiRetry(
      async (candidateModel) => {
        model = candidateModel;
        return generateContent({
          model: candidateModel,
          contents: [
            ...contents,
            {
              role: "user",
              parts: [
                {
                  text: `Your previous response failed JSON/schema validation: ${validationError}. Return ONLY a valid JSON object conforming to AgentCampaignDraftSchema.`,
                },
              ],
            },
          ],
          config: {
            systemInstruction,
            responseMimeType: "application/json",
          },
        });
      },
      { models, sleep: deps.sleep },
    );
    inputTokens += repairResponse.usageMetadata?.promptTokenCount ?? 0;
    outputTokens += repairResponse.usageMetadata?.candidatesTokenCount ?? 0;
    draftResult = tryParseDraft(repairResponse.text ?? "");
  }

  const finalDraft: AgentCampaignDraft = draftResult.ok
    ? {
        ...draftResult.data,
        recipients:
          draftResult.data.recipients.length > 0
            ? draftResult.data.recipients.slice(0, maxRecipients)
            : latestValidEmails,
      }
    : {
        campaignName: "AI Drafted Outreach Campaign",
        icpSummary: params.request.prompt.slice(0, 180),
        subject: "Quick question regarding your workflow",
        body: `Hi there,\n\n${params.request.prompt}\n\nOpen to a brief 10-minute chat this week?\n\nBest,\nRelayOps`,
        recommendedDelayMs: 2000,
        recommendedHourlyLimit: latestPreview.hourlyLimit,
        recipients: latestValidEmails,
        samplePersonalizations: latestValidEmails.slice(0, 3).map((email) => ({
          email,
          opener: `Reaching out regarding ${params.request.prompt.slice(0, 60)}.`,
        })),
        warnings: [
          ...latestWarnings,
          "Fallback draft generated because model output could not be validated after repair retry.",
        ],
        schedulePreview: latestPreview,
      };

  const estimatedCostUsd = estimateGeminiCostUsd(
    model,
    inputTokens,
    outputTokens,
  );

  const inserted = await deps.pool.query<AgentRunRow>(
    `INSERT INTO agent_runs (
       user_id,
       run_type,
       prompt,
       model,
       status,
       tool_trace,
       draft_payload,
       input_tokens,
       output_tokens,
       estimated_cost_usd
     )
     VALUES ($1, 'prompt_to_campaign', $2, $3, 'pending_approval', $4::jsonb, $5::jsonb, $6, $7, $8)
     RETURNING *`,
    [
      params.userId,
      params.request.prompt,
      model,
      JSON.stringify(toolTrace),
      JSON.stringify(finalDraft),
      inputTokens,
      outputTokens,
      estimatedCostUsd,
    ],
  );

  return {
    run: mapAgentRunRow(inserted.rows[0]),
    draft: finalDraft,
  };
}
