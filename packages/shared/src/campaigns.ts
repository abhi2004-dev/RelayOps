import { z } from "zod";

export const SendingModeSchema = z.enum([
  "gmail_oauth",
  "smtp",
  "sandbox_capture",
]);
export type SendingMode = z.infer<typeof SendingModeSchema>;

export const OAuthStatusSchema = z.enum(["connected", "expired", "none"]);
export type OAuthStatus = z.infer<typeof OAuthStatusSchema>;

export const EmailStatusSchema = z.enum([
  "scheduled",
  "processing",
  "sent",
  "failed",
  "cancelled",
]);
export type EmailStatus = z.infer<typeof EmailStatusSchema>;

export const CreateCampaignSchema = z.object({
  senderId: z.string().uuid().optional(),
  name: z.string().trim().min(1, "Campaign name is required"),
  subject: z.string().trim().min(1, "Subject is required"),
  body: z.string().min(1, "Body is required"),
  recipients: z
    .array(z.string().trim().email("Invalid recipient email"))
    .min(1, "At least one recipient email is required")
    .max(2000, "A campaign can include at most 2000 recipients"),
  startAt: z.string().datetime({ offset: true }),
  delayMs: z.number().int().min(0),
  hourlyLimit: z.number().int().min(1),
});

export type CreateCampaignInput = z.infer<typeof CreateCampaignSchema>;

export interface Sender {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  hourlyLimit: number;
  sendingMode: SendingMode;
  oauthStatus: OAuthStatus;
  oauthConnected: boolean;
  oauthConnectedAt: string | null;
  createdAt: string;
}

export interface Campaign {
  id: string;
  userId: string;
  senderId: string;
  name: string;
  subject: string;
  body: string;
  startAt: string;
  delayMs: number;
  hourlyLimit: number;
  status: string;
  createdAt: string;
}

export interface CampaignWithCounts extends Campaign {
  counts: {
    total: number;
    scheduled: number;
    processing: number;
    sent: number;
    failed: number;
    cancelled?: number;
  };
}

export interface EmailJob {
  id: string;
  campaignId: string;
  userId: string;
  senderId: string;
  recipient: string;
  subject: string;
  body: string;
  scheduledAt: string;
  status: EmailStatus;
  sentAt: string | null;
  messageId: string | null;
  previewUrl: string | null;
  lastError: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export interface SandboxMessage {
  id: string;
  userId: string;
  emailJobId: string;
  campaignId: string | null;
  fromAddress: string;
  toAddress: string;
  subject: string;
  textBody: string;
  rawMime: string;
  headersJson: Record<string, string | string[]>;
  deliveryLatencyMs: number;
  createdAt: string;
}
