import type Redis from "ioredis";
import type { Pool } from "pg";
import { logger } from "../lib/logger";
import {
  emailQueue,
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "./emailQueue";

export interface ReconcileJobHandle {
  getState: () => Promise<string>;
  remove: () => Promise<void>;
}

export interface ReconcileDeps {
  pool: Pool;
  redis?: Pick<Redis, "scan" | "del">;
  getJob?: (jobId: string) => Promise<ReconcileJobHandle | undefined | null>;
  enqueueEmailJob?: EnqueueEmailJobFn;
}

export interface ReconcileSummary {
  recoveredCount: number;
  reEnqueuedCount: number;
  removedFailedCount: number;
  expiredGuestsCount: number;
  purgedGuestsCount: number;
}

const REMOVABLE_STATES = new Set(["waiting", "delayed", "prioritized", "failed"]);

async function scanAndDeleteKeys(
  redis: Pick<Redis, "scan" | "del">,
  pattern: string,
): Promise<number> {
  let cursor = "0";
  let deleted = 0;

  do {
    const [nextCursor, keys] = await redis.scan(
      cursor,
      "MATCH",
      pattern,
      "COUNT",
      100,
    );
    cursor = nextCursor;
    if (keys.length > 0) {
      await redis.del(...keys);
      deleted += keys.length;
    }
  } while (cursor !== "0");

  return deleted;
}

/**
 * Two-phase guest expiration & purge:
 * - Phase A: Mark newly expired guests as 'expiring', cancel scheduled jobs in Postgres,
 *   and remove non-active BullMQ jobs safely (never calling remove() on 'active' jobs).
 * - Phase B: Hard purge guests past the 2-minute grace window with zero 'processing' jobs,
 *   cleaning Redis keys via non-blocking SCAN and deleting user + child rows transactionally.
 */
async function cleanupExpiredGuests(
  pool: Pool,
  getJob: (jobId: string) => Promise<ReconcileJobHandle | undefined | null>,
  redis?: Pick<Redis, "scan" | "del">,
): Promise<{ expiredGuestsCount: number; purgedGuestsCount: number }> {
  // Phase A: Expire & Drain
  const toExpireRes = await pool.query<{ id: string }>(
    `SELECT id
     FROM users
     WHERE role = 'guest'
       AND cleanup_state = 'active'
       AND expires_at IS NOT NULL
       AND expires_at <= NOW()`,
  );

  let expiredGuestsCount = 0;
  for (const user of toExpireRes.rows) {
    const client = await pool.connect();
    let cancelledJobIds: string[] = [];

    try {
      await client.query("BEGIN");
      const marked = await client.query<{ id: string }>(
        `UPDATE users
         SET cleanup_state = 'expiring'
         WHERE id = $1 AND cleanup_state = 'active'
         RETURNING id`,
        [user.id],
      );

      if (marked.rows[0]) {
        const cancelled = await client.query<{ id: string }>(
          `UPDATE email_jobs
           SET status = 'cancelled',
               updated_at = NOW()
           WHERE user_id = $1 AND status = 'scheduled'
           RETURNING id`,
          [user.id],
        );
        cancelledJobIds = cancelled.rows.map((r) => r.id);
        expiredGuestsCount += 1;
      }

      await client.query("COMMIT");
    } catch (txErr) {
      await client.query("ROLLBACK");
      logger.warn(
        { err: txErr, guestUserId: user.id },
        "Failed Phase A expiration transaction for guest user",
      );
      continue;
    } finally {
      client.release();
    }

    if (cancelledJobIds.length > 0) {
      await Promise.allSettled(
        cancelledJobIds.map(async (jobId) => {
          const existing = await getJob(jobId);
          if (!existing) return;
          const state = await existing.getState();
          // Never remove 'active' jobs; worker checks expiry and aborts cleanly
          if (REMOVABLE_STATES.has(state)) {
            await existing.remove();
          }
        }),
      );
    }
  }

  // Phase B: Hard Purge after 2-minute grace window and zero 'processing' jobs
  const toPurgeRes = await pool.query<{ id: string }>(
    `SELECT u.id
     FROM users u
     WHERE u.role = 'guest'
       AND u.cleanup_state = 'expiring'
       AND u.expires_at IS NOT NULL
       AND u.expires_at <= NOW() - INTERVAL '2 minutes'
       AND NOT EXISTS (
         SELECT 1
         FROM email_jobs j
         WHERE j.user_id = u.id AND j.status = 'processing'
       )`,
  );

  let purgedGuestsCount = 0;
  for (const user of toPurgeRes.rows) {
    if (redis) {
      const senderRows = await pool.query<{ id: string }>(
        "SELECT id FROM senders WHERE user_id = $1",
        [user.id],
      );
      await scanAndDeleteKeys(redis, `guest:quota:${user.id}:*`).catch(
        (err) => {
          logger.warn(
            { err, guestUserId: user.id },
            "Failed scanning guest quota Redis keys during purge",
          );
        },
      );
      for (const sender of senderRows.rows) {
        await scanAndDeleteKeys(redis, `rate:demo:${sender.id}:*`).catch(
          (err) => {
            logger.warn(
              { err, guestUserId: user.id, senderId: sender.id },
              "Failed scanning guest demo rate Redis keys during purge",
            );
          },
        );
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM sandbox_messages WHERE user_id = $1", [
        user.id,
      ]);
      await client.query("DELETE FROM agent_runs WHERE user_id = $1", [
        user.id,
      ]);
      await client.query("DELETE FROM email_jobs WHERE user_id = $1", [
        user.id,
      ]);
      await client.query("DELETE FROM campaigns WHERE user_id = $1", [
        user.id,
      ]);
      await client.query("DELETE FROM senders WHERE user_id = $1", [user.id]);
      const deletedUser = await client.query(
        "DELETE FROM users WHERE id = $1 AND role = 'guest'",
        [user.id],
      );
      await client.query("COMMIT");

      if ((deletedUser.rowCount ?? 0) > 0) {
        purgedGuestsCount += 1;
      }
    } catch (txErr) {
      await client.query("ROLLBACK");
      logger.warn(
        { err: txErr, guestUserId: user.id },
        "Failed Phase B hard purge transaction for guest user",
      );
    } finally {
      client.release();
    }
  }

  return { expiredGuestsCount, purgedGuestsCount };
}

/**
 * Recovers stale 'processing' rows (where SMTP send never completed within 90s),
 * ensures every 'scheduled' email_jobs row has a live job in BullMQ,
 * and runs two-phase cleanup for expired ephemeral guest sessions.
 */
export async function reconcileScheduledJobs(
  deps: ReconcileDeps,
): Promise<ReconcileSummary> {
  const getJob = deps.getJob ?? ((jobId: string) => emailQueue.getJob(jobId));
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;

  const { expiredGuestsCount, purgedGuestsCount } =
    await cleanupExpiredGuests(deps.pool, getJob, deps.redis);

  const staleResetResult = await deps.pool.query<{ id: string }>(
    `UPDATE email_jobs
     SET status = 'scheduled',
         updated_at = NOW()
     WHERE status = 'processing'
       AND message_id IS NULL
       AND updated_at < NOW() - INTERVAL '90 seconds'
     RETURNING id`,
  );
  const recoveredCount =
    staleResetResult.rowCount ?? staleResetResult.rows.length;

  const scheduledResult = await deps.pool.query<{
    id: string;
    scheduled_at: Date | string;
  }>(
    `SELECT j.id, j.scheduled_at
     FROM email_jobs j
     JOIN users u ON u.id = j.user_id
     WHERE j.status = 'scheduled'
       AND (u.role <> 'guest' OR (u.cleanup_state = 'active' AND u.expires_at > NOW()))
     ORDER BY j.scheduled_at ASC`,
  );

  let reEnqueuedCount = 0;
  let removedFailedCount = 0;

  for (const row of scheduledResult.rows) {
    const existing = await getJob(row.id);

    if (!existing) {
      await enqueue({
        id: row.id,
        scheduledAt: new Date(row.scheduled_at),
      });
      reEnqueuedCount += 1;
      continue;
    }

    const state = await existing.getState();
    if (state === "failed") {
      await existing.remove();
      removedFailedCount += 1;
      await enqueue({
        id: row.id,
        scheduledAt: new Date(row.scheduled_at),
      });
      reEnqueuedCount += 1;
    }
    // Leave 'waiting', 'delayed', 'active', 'prioritized', etc. untouched
  }

  logger.info(
    {
      recoveredCount,
      reEnqueuedCount,
      removedFailedCount,
      expiredGuestsCount,
      purgedGuestsCount,
      scheduledScanned: scheduledResult.rows.length,
    },
    "Completed email job reconciliation sweep",
  );

  return {
    recoveredCount,
    reEnqueuedCount,
    removedFailedCount,
    expiredGuestsCount,
    purgedGuestsCount,
  };
}
