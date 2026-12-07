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
  getJob?: (jobId: string) => Promise<ReconcileJobHandle | undefined | null>;
  enqueueEmailJob?: EnqueueEmailJobFn;
}

export interface ReconcileSummary {
  recoveredCount: number;
  reEnqueuedCount: number;
  removedFailedCount: number;
}

/**
 * Recovers stale 'processing' rows (where SMTP send never completed within 90s)
 * and ensures every 'scheduled' email_jobs row has a live job in BullMQ.
 */
export async function reconcileScheduledJobs(
  deps: ReconcileDeps,
): Promise<ReconcileSummary> {
  const getJob = deps.getJob ?? ((jobId: string) => emailQueue.getJob(jobId));
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;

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
    `SELECT id, scheduled_at
     FROM email_jobs
     WHERE status = 'scheduled'
     ORDER BY scheduled_at ASC`,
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
      scheduledScanned: scheduledResult.rows.length,
    },
    "Completed email job reconciliation sweep",
  );

  return { recoveredCount, reEnqueuedCount, removedFailedCount };
}
