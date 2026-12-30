import { z } from "zod";
import { CreateCampaignSchema } from "./campaigns";

export const AgentLeadObjectSchema = z.object({
  email: z.string().trim().min(1),
  name: z.string().trim().optional(),
  company: z.string().trim().optional(),
  role: z.string().trim().optional(),
});

export const AgentLeadSchema = z.union([
  z.string().trim().min(1),
  AgentLeadObjectSchema,
]);

export type AgentLead = z.infer<typeof AgentLeadSchema>;

export const AgentPlanRequestSchema = z.object({
  prompt: z.string().trim().min(1, "Prompt is required"),
  leads: z.array(AgentLeadSchema).optional().default([]),
  senderId: z.string().uuid().optional(),
  startAt: z.string().datetime({ offset: true }).optional(),
});

export type AgentPlanRequest = z.infer<typeof AgentPlanRequestSchema>;

export const AgentSchedulePreviewSchema = z.object({
  totalRecipients: z.number().int().min(0),
  currentHourUsed: z.number().int().min(0),
  hourlyLimit: z.number().int().min(1),
  willSpillOverNextHour: z.boolean(),
  estimatedFinishIso: z.string(),
});

export const AgentCampaignDraftSchema = z.object({
  campaignName: z.string().trim().min(1),
  icpSummary: z.string().trim().min(1),
  subject: z.string().trim().min(1),
  body: z.string().min(1),
  recommendedDelayMs: z.number().int().min(0),
  recommendedHourlyLimit: z.number().int().min(1),
  recipients: z.array(z.string().trim().email()),
  samplePersonalizations: z.array(
    z.object({
      email: z.string().trim(),
      opener: z.string().trim(),
    }),
  ),
  warnings: z.array(z.string()),
  schedulePreview: AgentSchedulePreviewSchema,
});

export type AgentCampaignDraft = z.infer<typeof AgentCampaignDraftSchema>;

export const AgentApproveRequestSchema = CreateCampaignSchema;
export type AgentApproveRequest = z.infer<typeof AgentApproveRequestSchema>;

export const ReplyTriageLabelSchema = z.enum([
  "interested",
  "not_interested",
  "out_of_office",
  "unsubscribe",
  "wrong_person",
]);

export type ReplyTriageLabel = z.infer<typeof ReplyTriageLabelSchema>;

export const ReplyTriageActionSchema = z.enum([
  "notify_slack_and_pause",
  "pause_sequence",
  "reschedule_later",
  "suppress_permanently",
  "human_review",
]);

export type ReplyTriageAction = z.infer<typeof ReplyTriageActionSchema>;

export const ReplyTriageResultSchema = z.object({
  label: ReplyTriageLabelSchema,
  confidence: z.number().min(0).max(1),
  recommendedAction: ReplyTriageActionSchema,
  reasoning: z.string().trim().min(1),
});

export type ReplyTriageResult = z.infer<typeof ReplyTriageResultSchema>;

export const TriageReplyRequestSchema = z.object({
  replyText: z.string().trim().min(1, "Reply text is required"),
  senderEmail: z.string().trim().email().optional(),
});

export type TriageReplyRequest = z.infer<typeof TriageReplyRequestSchema>;

export type AgentRunType = "prompt_to_campaign" | "reply_triage";
export type AgentRunStatus =
  | "pending_approval"
  | "approved"
  | "rejected"
  | "completed"
  | "failed";

export interface AgentToolTraceEntry {
  toolName: string;
  args: Record<string, unknown>;
  result: unknown;
  durationMs: number;
}

export interface AgentRun {
  id: string;
  userId: string;
  runType: AgentRunType;
  prompt: string;
  model: string;
  status: AgentRunStatus;
  toolTrace: AgentToolTraceEntry[];
  draftPayload: Record<string, unknown> | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  campaignId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  isFallbackDemo?: boolean;
  fallbackReason?: string;
}
