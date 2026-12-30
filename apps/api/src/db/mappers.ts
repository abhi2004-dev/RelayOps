import type {
  AgentRun,
  AgentRunStatus,
  AgentRunType,
  AgentToolTraceEntry,
  Campaign,
  CampaignWithCounts,
  EmailJob,
  EmailStatus,
  Sender,
  SendingMode,
  SlackConnection,
  User,
} from "@relayops/shared";

export interface AgentRunRow {
  id: string;
  user_id: string;
  run_type: AgentRunType;
  prompt: string;
  model: string;
  status: AgentRunStatus;
  tool_trace: AgentToolTraceEntry[] | string;
  draft_payload: Record<string, unknown> | string | null;
  input_tokens: number;
  output_tokens: number;
  estimated_cost_usd: string | number;
  campaign_id: string | null;
  error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export interface UserRow {
  id: string;
  email: string;
  name: string | null;
  google_id: string | null;
  created_at: Date | string;
}

export interface SlackConnectionRow {
  id: string;
  user_id: string;
  webhook_url: string;
  channel_name: string | null;
  created_at: Date | string;
}

export interface SenderRow {
  id: string;
  user_id: string;
  email: string;
  name: string | null;
  hourly_limit: number;
  sending_mode?: SendingMode | string | null;
  oauth_connected_at?: Date | string | null;
  has_oauth_token?: boolean;
  created_at: Date | string;
}

export interface CampaignRow {
  id: string;
  user_id: string;
  sender_id: string;
  name: string;
  subject: string;
  body: string;
  start_at: Date | string;
  delay_ms: number;
  hourly_limit: number;
  status: string;
  created_at: Date | string;
}

export interface CampaignWithCountsRow extends CampaignRow {
  total: number;
  scheduled: number;
  processing: number;
  sent: number;
  failed: number;
  cancelled?: number;
}

export interface EmailJobRow {
  id: string;
  campaign_id: string;
  user_id: string;
  sender_id: string;
  recipient: string;
  subject: string;
  body: string;
  scheduled_at: Date | string;
  status: EmailStatus;
  sent_at: Date | string | null;
  message_id: string | null;
  preview_url: string | null;
  last_error: string | null;
  attempts: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function mapAgentRunRow(row: AgentRunRow): AgentRun {
  const toolTrace =
    typeof row.tool_trace === "string"
      ? (JSON.parse(row.tool_trace) as AgentToolTraceEntry[])
      : (row.tool_trace ?? []);
  const draftPayload =
    typeof row.draft_payload === "string"
      ? (JSON.parse(row.draft_payload) as Record<string, unknown>)
      : (row.draft_payload ?? null);

  return {
    id: row.id,
    userId: row.user_id,
    runType: row.run_type,
    prompt: row.prompt,
    model: row.model,
    status: row.status,
    toolTrace,
    draftPayload,
    inputTokens: Number(row.input_tokens),
    outputTokens: Number(row.output_tokens),
    estimatedCostUsd: Number(row.estimated_cost_usd),
    campaignId: row.campaign_id,
    error: row.error,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapUserRow(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    googleId: row.google_id,
    createdAt: toIso(row.created_at),
  };
}

export function mapSlackConnectionRow(
  row: SlackConnectionRow,
): SlackConnection {
  return {
    id: row.id,
    userId: row.user_id,
    webhookUrl: row.webhook_url,
    channelName: row.channel_name,
    createdAt: toIso(row.created_at),
  };
}

export function mapSenderRow(row: SenderRow): Sender {
  const mode: SendingMode =
    row.sending_mode === "gmail_oauth" ? "gmail_oauth" : "smtp";
  const oauthConnected = Boolean(
    mode === "gmail_oauth" && (row.oauth_connected_at || row.has_oauth_token),
  );

  return {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    name: row.name,
    hourlyLimit: row.hourly_limit,
    sendingMode: mode,
    oauthConnected,
    oauthConnectedAt: row.oauth_connected_at
      ? toIso(row.oauth_connected_at)
      : null,
    createdAt: toIso(row.created_at),
  };
}

export function mapCampaignRow(row: CampaignRow): Campaign {
  return {
    id: row.id,
    userId: row.user_id,
    senderId: row.sender_id,
    name: row.name,
    subject: row.subject,
    body: row.body,
    startAt: toIso(row.start_at),
    delayMs: row.delay_ms,
    hourlyLimit: row.hourly_limit,
    status: row.status,
    createdAt: toIso(row.created_at),
  };
}

export function mapCampaignWithCountsRow(
  row: CampaignWithCountsRow,
): CampaignWithCounts {
  return {
    ...mapCampaignRow(row),
    counts: {
      total: Number(row.total),
      scheduled: Number(row.scheduled),
      processing: Number(row.processing),
      sent: Number(row.sent),
      failed: Number(row.failed),
      ...(row.cancelled !== undefined
        ? { cancelled: Number(row.cancelled) }
        : {}),
    },
  };
}

export function mapEmailJobRow(row: EmailJobRow): EmailJob {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    userId: row.user_id,
    senderId: row.sender_id,
    recipient: row.recipient,
    subject: row.subject,
    body: row.body,
    scheduledAt: toIso(row.scheduled_at),
    status: row.status,
    sentAt: row.sent_at ? toIso(row.sent_at) : null,
    messageId: row.message_id,
    previewUrl: row.preview_url,
    lastError: row.last_error,
    attempts: row.attempts,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}
