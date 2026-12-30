import {
  DelayedError,
  Worker,
  type ConnectionOptions,
  type Job,
} from "bullmq";
import type Redis from "ioredis";
import type { Pool } from "pg";
import { runMigrations } from "./db/migrate";
import { createPgPool } from "./db/pool";
import { loadEnv } from "./lib/env";
import { logger } from "./lib/logger";
import { createBullMQConnection, createRedisClient } from "./lib/redis";
import {
  EMAIL_QUEUE_NAME,
  closeEmailQueue,
  type EmailDeliveryJobData,
} from "./queue/emailQueue";
import {
  RATE_LIMIT_HITS_REDIS_KEY,
  checkAndConsumeHourlyLimit,
  refundHourlyLimit,
  shouldNotifySlackRateLimit,
  type RateLimitCheckResult,
} from "./queue/rateLimiter";
import { reconcileScheduledJobs } from "./queue/reconcile";
import {
  GmailTokenExpiredError,
  closeMailer,
  sendEmail,
  sendViaGmailOAuth,
  sendViaSandboxCapture,
  type SendEmailResult,
} from "./services/mailer";
import { notifySlackRateLimit } from "./services/slack";

loadEnv();

const workerLogger = logger.child({ component: "relayops-worker" });

interface JoinedEmailJobRow {
  id: string;
  campaign_id: string;
  user_id: string;
  sender_id: string;
  recipient: string;
  subject: string;
  body: string;
  status: string;
  user_role: string;
  user_expires_at: Date | string | null;
  user_cleanup_state: string;
  sender_email: string;
  sender_name: string | null;
  sender_hourly_limit: number;
  sending_mode: string;
  oauth_refresh_token_enc: string | null;
  campaign_hourly_limit: number | null;
}

export interface EmailProcessorDeps {
  pool: Pool;
  redis: Pick<Redis, "eval" | "set" | "incr">;
  sendEmail?: typeof sendEmail;
  sendViaGmailOAuth?: typeof sendViaGmailOAuth;
  sendViaSandboxCapture?: typeof sendViaSandboxCapture;
  checkHourlyLimit?: (
    redis: Pick<Redis, "eval">,
    senderId: string,
    limit: number,
    nowMs?: number,
    windowSeconds?: number,
  ) => Promise<RateLimitCheckResult>;
  refundHourlyLimit?: (
    redis: Pick<Redis, "eval">,
    senderId: string,
    windowKey: string,
  ) => Promise<number>;
  shouldNotifySlack?: (
    redis: Pick<Redis, "set">,
    senderId: string,
    windowKey: string,
  ) => Promise<boolean>;
  notifySlack?: typeof notifySlackRateLimit;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function formatFromAddress(email: string, name: string | null): string {
  if (!name || name.trim() === "") return email;
  const escapedName = name.replace(/"/g, '\\"');
  return `"${escapedName}" <${email}>`;
}

export function createEmailJobProcessor(deps: EmailProcessorDeps) {
  const send = deps.sendEmail ?? sendEmail;
  const sendGmail = deps.sendViaGmailOAuth ?? sendViaGmailOAuth;
  const sendSandbox = deps.sendViaSandboxCapture ?? sendViaSandboxCapture;
  const checkLimit = deps.checkHourlyLimit ?? checkAndConsumeHourlyLimit;
  const refundLimit = deps.refundHourlyLimit ?? refundHourlyLimit;
  const shouldAlert = deps.shouldNotifySlack ?? shouldNotifySlackRateLimit;
  const alertSlack = deps.notifySlack ?? notifySlackRateLimit;

  return async function processEmailJob(
    job: Pick<Job<EmailDeliveryJobData>, "data" | "attemptsMade" | "opts" | "moveToDelayed">,
    token?: string,
  ): Promise<SendEmailResult | void> {
    const emailJobId = job.data.emailJobId;

    const loaded = await deps.pool.query<JoinedEmailJobRow>(
      `SELECT
         j.id,
         j.campaign_id,
         j.user_id,
         j.sender_id,
         j.recipient,
         j.subject,
         j.body,
         j.status,
         u.role AS user_role,
         u.expires_at AS user_expires_at,
         u.cleanup_state AS user_cleanup_state,
         s.email AS sender_email,
         s.name AS sender_name,
         s.hourly_limit AS sender_hourly_limit,
         s.sending_mode,
         s.oauth_refresh_token_enc,
         c.hourly_limit AS campaign_hourly_limit
       FROM email_jobs j
       JOIN users u ON u.id = j.user_id
       JOIN senders s ON s.id = j.sender_id
       JOIN campaigns c ON c.id = j.campaign_id
       WHERE j.id = $1
       LIMIT 1`,
      [emailJobId],
    );

    const record = loaded.rows[0];
    if (!record || record.status !== "scheduled") {
      return;
    }

    const isGuest = record.user_role === "guest";

    if (isGuest) {
      const expiresAtMs = record.user_expires_at
        ? new Date(record.user_expires_at).getTime()
        : 0;

      if (record.user_cleanup_state !== "active" || expiresAtMs <= Date.now()) {
        await deps.pool.query(
          `UPDATE email_jobs
           SET status = 'cancelled',
               updated_at = NOW()
           WHERE id = $1 AND status = 'scheduled'`,
          [emailJobId],
        );
        workerLogger.info(
          { emailJobId, userId: record.user_id },
          "Cancelled queued job for expired guest session",
        );
        return;
      }

      // Hard Sandbox Guard (Defense-in-Depth): Guests can NEVER use external transports
      if (record.sending_mode !== "sandbox_capture") {
        workerLogger.error(
          {
            event: "security_invariant_violation",
            emailJobId,
            userId: record.user_id,
            senderId: record.sender_id,
            sendingMode: record.sending_mode,
          },
          "Blocked external delivery for guest tenant",
        );
        await deps.pool.query(
          `UPDATE email_jobs
           SET status = 'failed',
               last_error = 'Blocked external delivery for guest tenant',
               updated_at = NOW()
           WHERE id = $1`,
          [emailJobId],
        );
        return;
      }
    }

    const hourlyLimit =
      record.campaign_hourly_limit ?? record.sender_hourly_limit;
    const windowSeconds = isGuest ? 60 : 3600;
    const rateResult = await checkLimit(
      deps.redis,
      record.sender_id,
      hourlyLimit,
      Date.now(),
      windowSeconds,
    );

    if (!rateResult.allowed) {
      await deps.redis.incr(RATE_LIMIT_HITS_REDIS_KEY).catch((err) => {
        workerLogger.warn(
          { err: err instanceof Error ? err.message : String(err), emailJobId },
          "Failed to increment Redis rate_limit_hits_total metric",
        );
      });

      if (!isGuest) {
        shouldAlert(deps.redis, record.sender_id, rateResult.windowKey)
          .then((shouldNotify) => {
            if (shouldNotify) {
              return alertSlack(deps.pool, {
                userId: record.user_id,
                senderEmail: record.sender_email,
                limit: hourlyLimit,
                windowKey: rateResult.windowKey,
                nextHourStartMs: rateResult.nextHourStartMs,
              });
            }
            return undefined;
          })
          .catch((err) => {
            workerLogger.warn(
              { err, emailJobId },
              "Non-blocking Slack rate-limit notification error",
            );
          });
      }

      const jitterMaxMs = isGuest ? 1000 : 5000;
      const targetTimestamp =
        rateResult.nextHourStartMs + Math.floor(Math.random() * jitterMaxMs);
      await job.moveToDelayed(targetTimestamp, token);
      throw new DelayedError("Hourly sender limit reached");
    }

    const claimed = await deps.pool.query<{ id: string }>(
      `UPDATE email_jobs
       SET status = 'processing',
           attempts = attempts + 1,
           updated_at = NOW()
       WHERE id = $1 AND status = 'scheduled'
       RETURNING id`,
      [emailJobId],
    );

    if ((claimed.rowCount ?? claimed.rows.length) === 0) {
      await refundLimit(
        deps.redis,
        record.sender_id,
        rateResult.windowKey,
      ).catch(() => {});
      return;
    }

    try {
      if (isGuest || record.sending_mode === "sandbox_capture") {
        // Double-check guest active state before recording virtual capture
        if (isGuest) {
          const recheck = await deps.pool.query<{
            cleanup_state: string;
            expires_at: Date | string | null;
          }>(
            "SELECT cleanup_state, expires_at FROM users WHERE id = $1 LIMIT 1",
            [record.user_id],
          );
          const u = recheck.rows[0];
          const expMs = u?.expires_at ? new Date(u.expires_at).getTime() : 0;
          if (!u || u.cleanup_state !== "active" || expMs <= Date.now()) {
            await deps.pool.query(
              `UPDATE email_jobs
               SET status = 'cancelled',
                   updated_at = NOW()
               WHERE id = $1`,
              [emailJobId],
            );
            return;
          }
        }

        const captured = await sendSandbox({
          fromEmail: record.sender_email,
          fromName: record.sender_name,
          to: record.recipient,
          subject: record.subject,
          body: record.body,
          jobId: emailJobId,
        });

        await deps.pool.query(
          `INSERT INTO sandbox_messages (
             user_id,
             email_job_id,
             campaign_id,
             from_address,
             to_address,
             subject,
             text_body,
             raw_mime,
             headers_json,
             delivery_latency_ms
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
           ON CONFLICT (email_job_id) DO NOTHING`,
          [
            record.user_id,
            emailJobId,
            record.campaign_id,
            captured.fromAddress,
            record.recipient,
            record.subject,
            record.body,
            captured.rawMime,
            JSON.stringify(captured.headersJson),
            captured.deliveryLatencyMs,
          ],
        );

        await deps.pool.query(
          `UPDATE email_jobs
           SET status = 'sent',
               sent_at = NOW(),
               message_id = $2,
               preview_url = NULL,
               last_error = NULL,
               updated_at = NOW()
           WHERE id = $1`,
          [emailJobId, captured.messageId],
        );

        workerLogger.info(
          {
            emailJobId,
            recipient: record.recipient,
            messageId: captured.messageId,
            mode: "sandbox_capture",
          },
          "Email captured in sandbox virtual inbox",
        );

        return {
          messageId: captured.messageId,
          previewUrl: null,
        };
      }

      // Only authenticated developer rows can reach external transports
      if (record.user_role !== "developer") {
        throw new Error("External transport requires developer role");
      }

      const result =
        record.sending_mode === "gmail_oauth" && record.oauth_refresh_token_enc
          ? await sendGmail({
              fromEmail: record.sender_email,
              fromName: record.sender_name,
              to: record.recipient,
              subject: record.subject,
              body: record.body,
              refreshTokenEnc: record.oauth_refresh_token_enc,
            })
          : await send({
              from: formatFromAddress(record.sender_email, record.sender_name),
              to: record.recipient,
              subject: record.subject,
              text: record.body,
            });

      await deps.pool.query(
        `UPDATE email_jobs
         SET status = 'sent',
             sent_at = NOW(),
             message_id = $2,
             preview_url = $3,
             last_error = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [emailJobId, result.messageId, result.previewUrl],
      );

      workerLogger.info(
        {
          emailJobId,
          recipient: record.recipient,
          messageId: result.messageId,
          previewUrl: result.previewUrl,
        },
        "Email delivered",
      );

      return result;
    } catch (err) {
      await refundLimit(
        deps.redis,
        record.sender_id,
        rateResult.windowKey,
      ).catch((refundErr: unknown) => {
        workerLogger.warn(
          {
            err: refundErr instanceof Error ? refundErr.message : String(refundErr),
            emailJobId,
            windowKey: rateResult.windowKey,
          },
          "Best-effort hourly quota refund failed",
        );
      });

      if (err instanceof GmailTokenExpiredError) {
        await deps.pool
          .query("UPDATE senders SET oauth_status = 'expired' WHERE id = $1", [
            record.sender_id,
          ])
          .catch((statusErr: unknown) => {
            workerLogger.warn(
              { err: statusErr, senderId: record.sender_id },
              "Failed to mark sender oauth_status as expired",
            );
          });
      }

      const errorMessage =
        err instanceof Error ? err.message : String(err);
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;
      const nextStatus = isFinalAttempt ? "failed" : "scheduled";

      await deps.pool.query(
        `UPDATE email_jobs
         SET status = $2,
             last_error = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [emailJobId, nextStatus, errorMessage],
      );

      workerLogger.error(
        {
          err: errorMessage,
          emailJobId,
          attemptsMade: job.attemptsMade + 1,
          maxAttempts,
          nextStatus,
        },
        "Email delivery failed",
      );

      throw err;
    }
  };
}

const RECONCILE_INTERVAL_MS = 60_000;

export interface SequentialShutdownDeps {
  stopSweeper: () => void;
  closeWorker: () => Promise<void>;
  closeMailer: () => Promise<void>;
  closeEmailQueue: () => Promise<void>;
  closeWorkerRedis: () => Promise<void>;
  closeRateLimitRedis: () => Promise<void>;
  closePool: () => Promise<void>;
}

/**
 * Tears down worker dependencies strictly in order so active SMTP/DB work
 * drains cleanly before connections close.
 */
export async function runSequentialShutdown(
  deps: SequentialShutdownDeps,
): Promise<void> {
  deps.stopSweeper();
  await deps.closeWorker().catch((err) => {
    workerLogger.warn({ err }, "Error closing BullMQ worker");
  });
  await deps.closeMailer().catch((err) => {
    workerLogger.warn({ err }, "Error closing SMTP mailer");
  });
  await deps.closeEmailQueue().catch((err) => {
    workerLogger.warn({ err }, "Error closing BullMQ emailQueue");
  });
  await deps.closeWorkerRedis().catch((err) => {
    workerLogger.warn({ err }, "Error closing BullMQ worker Redis connection");
  });
  await deps.closeRateLimitRedis().catch((err) => {
    workerLogger.warn({ err }, "Error closing rate-limiter Redis connection");
  });
  await deps.closePool().catch((err) => {
    workerLogger.warn({ err }, "Error closing PostgreSQL pool");
  });
}

async function bootWorker(): Promise<void> {
  const concurrency = parsePositiveInt(process.env.WORKER_CONCURRENCY, 5);
  const minDelayMs = parsePositiveInt(process.env.MIN_DELAY_MS, 2000);

  const pool = createPgPool();
  const rateLimitRedis = createRedisClient();
  const workerConnection = createBullMQConnection();

  await runMigrations(pool);
  await reconcileScheduledJobs({ pool, redis: rateLimitRedis });

  const processor = createEmailJobProcessor({
    pool,
    redis: rateLimitRedis,
  });

  const worker = new Worker<EmailDeliveryJobData>(
    EMAIL_QUEUE_NAME,
    processor,
    {
      connection: workerConnection as unknown as ConnectionOptions,
      concurrency,
      limiter: {
        max: 1,
        duration: minDelayMs,
      },
    },
  );

  worker.on("failed", (job, err) => {
    workerLogger.warn(
      { jobId: job?.id, err: err.message },
      "BullMQ job failed",
    );
  });

  worker.on("error", (err) => {
    workerLogger.error({ err: err.message }, "BullMQ worker error");
  });

  await worker.waitUntilReady();

  let isSweeping = false;
  const sweepTimer = setInterval(() => {
    if (isSweeping) return;
    isSweeping = true;
    reconcileScheduledJobs({ pool, redis: rateLimitRedis })
      .catch((err) => {
        workerLogger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "Periodic stale-job reconciliation sweep failed",
        );
      })
      .finally(() => {
        isSweeping = false;
      });
  }, RECONCILE_INTERVAL_MS);

  workerLogger.info(
    {
      concurrency,
      minDelayMs,
      reconcileIntervalMs: RECONCILE_INTERVAL_MS,
      queue: EMAIL_QUEUE_NAME,
    },
    "RelayOps worker booted",
  );

  let isShuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    workerLogger.info({ signal }, "Shutting down RelayOps worker");

    await runSequentialShutdown({
      stopSweeper: () => clearInterval(sweepTimer),
      closeWorker: () => worker.close(),
      closeMailer,
      closeEmailQueue,
      closeWorkerRedis: () =>
        workerConnection.quit().then(() => undefined).catch(() => {
          workerConnection.disconnect();
        }),
      closeRateLimitRedis: () =>
        rateLimitRedis.quit().then(() => undefined).catch(() => {
          rateLimitRedis.disconnect();
        }),
      closePool: () => pool.end(),
    });

    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

if (require.main === module) {
  bootWorker().catch((err) => {
    workerLogger.error({ err }, "RelayOps worker failed to boot");
    process.exit(1);
  });
}
