import { Queue, type ConnectionOptions } from "bullmq";
import { createRedisClient } from "../lib/redis";

export const EMAIL_QUEUE_NAME = "email-delivery";

export interface EmailDeliveryJobData {
  emailJobId: string;
}

const queueConnection = createRedisClient(undefined, {
  lazyConnect: true,
  maxRetriesPerRequest: null,
});

export const emailQueue = new Queue<EmailDeliveryJobData>(EMAIL_QUEUE_NAME, {
  connection: queueConnection as unknown as ConnectionOptions,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 5000,
    },
    removeOnComplete: { count: 1000 },
    removeOnFail: { count: 1000 },
  },
});

export type EnqueueEmailJobFn = (job: {
  id: string;
  scheduledAt: Date;
}) => Promise<void>;

/**
 * Enqueues a single email job into BullMQ using the DB row ID as BullMQ jobId
 * for enqueue-level idempotency.
 */
export async function enqueueEmailJob(job: {
  id: string;
  scheduledAt: Date;
}): Promise<void> {
  const delay = Math.max(0, job.scheduledAt.getTime() - Date.now());
  await emailQueue.add(
    "send-email",
    { emailJobId: job.id },
    { jobId: job.id, delay },
  );
}

/**
 * Closes the BullMQ queue and its dedicated Redis connection.
 */
export async function closeEmailQueue(): Promise<void> {
  try {
    await emailQueue.close();
  } finally {
    queueConnection.disconnect();
  }
}
