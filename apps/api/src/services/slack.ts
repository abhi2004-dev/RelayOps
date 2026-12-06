import type { Pool } from "pg";
import { logger } from "../lib/logger";

export interface RateLimitSlackPayload {
  userId: string;
  senderEmail: string;
  limit: number;
  windowKey: string;
  nextHourStartMs: number;
}

/**
 * Sends a Slack notification when a sender hits its hourly rate limit.
 * Resolves the webhook from slack_connections for the job's user_id, falling back
 * to SLACK_WEBHOOK_URL. Silently skips when no webhook URL is configured.
 */
export async function notifySlackRateLimit(
  pool: Pool,
  payload: RateLimitSlackPayload,
): Promise<void> {
  try {
    const result = await pool.query<{ webhook_url: string }>(
      "SELECT webhook_url FROM slack_connections WHERE user_id = $1 LIMIT 1",
      [payload.userId],
    );

    const webhookUrl =
      result.rows[0]?.webhook_url?.trim() ||
      process.env.SLACK_WEBHOOK_URL?.trim();

    if (!webhookUrl) {
      return;
    }

    const nextWindowIso = new Date(payload.nextHourStartMs).toISOString();
    const text = `RelayOps rate limit: sender ${payload.senderEmail} hit its hourly limit (${payload.limit}/hr) in window ${payload.windowKey}; overflow jobs were shifted to the next hour window (${nextWindowIso}).`;

    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });

    if (!response.ok) {
      logger.warn(
        { status: response.status, senderEmail: payload.senderEmail },
        "Slack rate-limit webhook returned non-2xx status",
      );
    }
  } catch (err) {
    logger.warn(
      { err, senderEmail: payload.senderEmail },
      "Failed to send Slack rate-limit notification",
    );
  }
}
