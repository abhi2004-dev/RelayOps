import type { Pool } from "pg";
import { logger } from "../lib/logger";
import {
  emailQueue,
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "./emailQueue";

export interface ReconcileDeps {
  pool: Pool;
  getJob?: (jobId: string) => Promise<unknown>;
  enqueueEmailJob?: EnqueueEmailJobFn;
}

export interface ReconcileSummary {
  recoveredCount: number;
  reEnqueuedCount: number;
}

/**
 * Recovers stale 'processing' rows (where SMTP send never completed) and ensures
 * every 'scheduled' email_jobs row has a corresponding job in BullMQ.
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
       AND updated_at < NOW() - INTERVAL '5 minutes'
     RETURNING id`,
  );
  const recoveredCount = staleResetResult.rowCount ?? staleResetResult.rows.length;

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
  for (const row of scheduledResult.rows) {
    const existing = await getJob(row.id);
    if (!existing) {
      await enqueue({
        id: row.id,
        scheduledAt: new Date(row.scheduled_at),
      });
      reEnqueuedCount += 1;
    }
  }

  logger.info(
    {
      recoveredCount,
      reEnqueuedCount,
      scheduledScanned: scheduledResult.rows.length,
    },
    "Completed email job boot reconciliation",
  );

  return { recoveredCount, reEnqueuedCount };
}
