import { z } from "zod";

export const SyncUserSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  name: z.string().trim().min(1).nullable().optional(),
  googleId: z.string().trim().min(1).nullable().optional(),
  refreshToken: z.string().trim().min(1).nullable().optional(),
});

export type SyncUserInput = z.infer<typeof SyncUserSchema>;

export interface User {
  id: string;
  email: string;
  name: string | null;
  googleId: string | null;
  createdAt: string;
}

export const SaveSlackConnectionSchema = z.object({
  webhookUrl: z
    .string()
    .trim()
    .url("Webhook URL must be a valid URL")
    .refine(
      (url) => url.startsWith("https://hooks.slack.com/"),
      "Webhook URL must start with https://hooks.slack.com/",
    ),
  channelName: z.string().trim().min(1).nullable().optional(),
});

export type SaveSlackConnectionInput = z.infer<
  typeof SaveSlackConnectionSchema
>;

export interface SlackConnection {
  id: string;
  userId: string;
  webhookUrl: string;
  channelName: string | null;
  createdAt: string;
}

export interface DashboardStats {
  scheduled: number;
  processing: number;
  sent: number;
  failed: number;
  totalCampaigns: number;
  currentHourSent: number;
  hourlyLimit: number;
  queueCounts: Record<string, number>;
}
