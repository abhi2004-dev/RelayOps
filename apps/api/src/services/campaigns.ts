import type { Pool, PoolClient } from "pg";
import type { CreateCampaignInput, UserRole } from "@relayops/shared";
import type { CampaignRow, EmailJobRow } from "../db/mappers";
import type { EnqueueEmailJobFn } from "../queue/emailQueue";

export interface ResolvedSender {
  id: string;
  user_id: string;
  sending_mode?: string;
}

export async function resolveCampaignSender(
  pool: Pool,
  senderId?: string,
  userId?: string,
  role: UserRole = "developer",
): Promise<ResolvedSender | null> {
  // Guests are strictly bound to their own sandbox_capture sender; ignore any client senderId
  if (role === "guest") {
    if (!userId) return null;
    const guestSender = await pool.query<ResolvedSender>(
      `SELECT id, user_id, sending_mode
       FROM senders
       WHERE user_id = $1 AND sending_mode = 'sandbox_capture'
       ORDER BY created_at ASC
       LIMIT 1`,
      [userId],
    );
    return guestSender.rows[0] ?? null;
  }

  if (senderId) {
    const res = userId
      ? await pool.query<ResolvedSender>(
          "SELECT id, user_id, sending_mode FROM senders WHERE id = $1 AND user_id = $2 LIMIT 1",
          [senderId, userId],
        )
      : await pool.query<ResolvedSender>(
          "SELECT id, user_id, sending_mode FROM senders WHERE id = $1 LIMIT 1",
          [senderId],
        );
    return res.rows[0] ?? null;
  }

  if (userId) {
    const byUser = await pool.query<ResolvedSender>(
      "SELECT id, user_id, sending_mode FROM senders WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1",
      [userId],
    );
    if (byUser.rows[0]) {
      return byUser.rows[0];
    }
  }

  const fallback = await pool.query<ResolvedSender>(
    `SELECT s.id, s.user_id, s.sending_mode
     FROM senders s
     JOIN users u ON u.id = s.user_id
     WHERE u.role = 'developer'
     ORDER BY s.created_at ASC
     LIMIT 1`,
  );
  return fallback.rows[0] ?? null;
}

/**
 * Inserts a campaign row and one email_jobs row per recipient using an existing
 * transaction client (`BEGIN` / `COMMIT` managed by caller).
 */
export async function insertCampaignAndJobsTx(
  client: PoolClient,
  sender: ResolvedSender,
  input: CreateCampaignInput,
  startAtMs: number,
): Promise<{ campaignRow: CampaignRow; jobRows: EmailJobRow[] }> {
  const insertedCampaign = await client.query<CampaignRow>(
    `INSERT INTO campaigns (
       user_id, sender_id, name, subject, body, start_at, delay_ms, hourly_limit
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      sender.user_id,
      sender.id,
      input.name,
      input.subject,
      input.body,
      new Date(startAtMs).toISOString(),
      input.delayMs,
      input.hourlyLimit,
    ],
  );
  const campaignRow = insertedCampaign.rows[0];

  const recipientList = input.recipients;
  const scheduledAtList = recipientList.map((_, index) =>
    new Date(startAtMs + index * input.delayMs).toISOString(),
  );

  const insertedJobs = await client.query<EmailJobRow>(
    `INSERT INTO email_jobs (
       campaign_id, user_id, sender_id, recipient, subject, body, scheduled_at
     )
     SELECT $1, $2, $3, t.recipient, $4, $5, t.scheduled_at
     FROM UNNEST($6::text[], $7::timestamptz[]) AS t(recipient, scheduled_at)
     RETURNING *`,
    [
      campaignRow.id,
      sender.user_id,
      sender.id,
      input.subject,
      input.body,
      recipientList,
      scheduledAtList,
    ],
  );

  return { campaignRow, jobRows: insertedJobs.rows };
}

export async function enqueueCreatedEmailJobs(
  jobRows: EmailJobRow[],
  enqueue: EnqueueEmailJobFn,
): Promise<void> {
  await Promise.all(
    jobRows.map((row) =>
      enqueue({
        id: row.id,
        scheduledAt: new Date(row.scheduled_at),
      }),
    ),
  );
}
