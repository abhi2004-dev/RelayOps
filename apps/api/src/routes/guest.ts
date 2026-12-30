import crypto from "node:crypto";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type Redis from "ioredis";
import type { Pool } from "pg";
import type { GuestConfig, GuestQuotas, GuestSessionStatus } from "@relayops/shared";
import {
  mapCampaignRow,
  mapEmailJobRow,
  type CampaignRow,
  type EmailJobRow,
} from "../db/mappers";
import { logger } from "../lib/logger";
import { requireGuest } from "../middleware/auth";
import {
  emailQueue,
  enqueueEmailJob,
  type EnqueueEmailJobFn,
} from "../queue/emailQueue";
import { HOURLY_RATE_LIMIT_LUA, formatUtcHourWindow } from "../queue/rateLimiter";
import type { ReconcileJobHandle } from "../queue/reconcile";
import {
  enqueueCreatedEmailJobs,
  insertCampaignAndJobsTx,
  resolveCampaignSender,
} from "../services/campaigns";
import {
  SAMPLE_FICTIONAL_LEADS,
  seedGuestWorkspace,
} from "../services/guestSeeder";
import {
  buildGuestSessionCookie,
  getClientIp,
  signGuestToken,
} from "../utils/guestToken";

const GUEST_SESSION_IP_HOURLY_LIMIT = 5;
const GUEST_DEMO_BURST_LIMIT = 3;
const GUEST_CAMPAIGN_AGENT_LIMIT = 3;
const GUEST_REPLY_TRIAGE_LIMIT = 5;
const GUEST_MAX_RECIPIENTS = 25;
const GUEST_DEMO_WINDOW_SECONDS = 60;
const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

let warnedNoTurnstile = false;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getGuestQuotaKeys(userId: string) {
  return {
    plan: `guest:quota:${userId}:plan`,
    triage: `guest:quota:${userId}:triage`,
    burst: `guest:quota:${userId}:burst`,
  };
}

export interface GuestRouterDeps {
  pool: Pool;
  redis: Pick<Redis, "get" | "eval">;
  enqueueEmailJob?: EnqueueEmailJobFn;
  getQueueJob?: (
    jobId: string,
  ) => Promise<ReconcileJobHandle | undefined | null>;
  fetchFn?: typeof fetch;
}

export function createGuestRouter(deps: GuestRouterDeps): Router {
  const router = Router();
  const enqueue = deps.enqueueEmailJob ?? enqueueEmailJob;
  const getQueueJob =
    deps.getQueueJob ?? ((jobId: string) => emailQueue.getJob(jobId));
  const fetchFn = deps.fetchFn ?? fetch;

  async function readGuestQuotas(userId: string): Promise<GuestQuotas> {
    const keys = getGuestQuotaKeys(userId);
    const [planRaw, triageRaw, burstRaw] = await Promise.all([
      deps.redis.get(keys.plan).catch(() => null),
      deps.redis.get(keys.triage).catch(() => null),
      deps.redis.get(keys.burst).catch(() => null),
    ]);

    return {
      campaignAgentUsed: planRaw ? Number(planRaw) || 0 : 0,
      campaignAgentLimit: GUEST_CAMPAIGN_AGENT_LIMIT,
      replyTriageUsed: triageRaw ? Number(triageRaw) || 0 : 0,
      replyTriageLimit: GUEST_REPLY_TRIAGE_LIMIT,
      demoBurstUsed: burstRaw ? Number(burstRaw) || 0 : 0,
      demoBurstLimit: GUEST_DEMO_BURST_LIMIT,
      maxRecipientsPerCampaign: GUEST_MAX_RECIPIENTS,
    };
  }

  router.get("/guest/config", (_req: Request, res: Response) => {
    const enabled = process.env.GUEST_DEMO_ENABLED?.trim() !== "false";
    const sessionTtlMinutes = parsePositiveInt(
      process.env.GUEST_SESSION_TTL_MINUTES,
      60,
    );
    const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || null;

    const payload: GuestConfig = {
      enabled,
      sessionTtlMinutes,
      turnstileSiteKey,
    };
    res.json(payload);
  });

  router.post(
    "/guest/session",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (process.env.GUEST_DEMO_ENABLED?.trim() === "false") {
          res.status(403).json({ error: "Guest demo mode is disabled" });
          return;
        }

        const clientIp = getClientIp(req);
        const turnstileSecret = process.env.TURNSTILE_SECRET_KEY?.trim();

        if (turnstileSecret) {
          const turnstileToken =
            typeof req.body?.turnstileToken === "string"
              ? req.body.turnstileToken.trim()
              : "";

          if (!turnstileToken) {
            res
              .status(403)
              .json({ error: "Turnstile human verification token is required" });
            return;
          }

          const verifyRes = await fetchFn(TURNSTILE_VERIFY_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              secret: turnstileSecret,
              response: turnstileToken,
              remoteip: clientIp,
            }).toString(),
          });

          const verifyJson = (await verifyRes.json().catch(() => ({}))) as {
            success?: boolean;
          };
          if (!verifyRes.ok || !verifyJson.success) {
            res.status(403).json({
              error: "Turnstile verification failed; please retry",
            });
            return;
          }
        } else if (!warnedNoTurnstile) {
          warnedNoTurnstile = true;
          logger.warn(
            "TURNSTILE_SECRET_KEY is not set; allowing guest session creation without Turnstile check",
          );
        }

        // Enforce 5 guest sessions per IP per UTC hour
        const hourBucket = formatUtcHourWindow(Date.now());
        const ipRateKey = `guest:ip:sessions:${clientIp}:${hourBucket}`;
        const rateRaw = (await deps.redis.eval(
          HOURLY_RATE_LIMIT_LUA,
          1,
          ipRateKey,
          GUEST_SESSION_IP_HOURLY_LIMIT,
          7200,
        )) as [number | string, number | string];

        if (Number(rateRaw[0]) !== 1) {
          res.status(429).json({
            error:
              "Hourly guest demo creation limit reached for this IP. Please retry later.",
          });
          return;
        }

        const ttlMinutes = parsePositiveInt(
          process.env.GUEST_SESSION_TTL_MINUTES,
          60,
        );
        const expiresAtMs = Date.now() + ttlMinutes * 60_000;
        const expiresAtIso = new Date(expiresAtMs).toISOString();
        const guestEmail = `guest+${crypto.randomUUID()}@sandbox.relayops.local`;

        const client = await deps.pool.connect();
        let guestUserId: string;

        try {
          await client.query("BEGIN");

          const userInsert = await client.query<{ id: string }>(
            `INSERT INTO users (email, name, role, expires_at, cleanup_state)
             VALUES ($1, 'Guest Evaluator', 'guest', $2, 'active')
             RETURNING id`,
            [guestEmail, expiresAtIso],
          );
          guestUserId = userInsert.rows[0].id;

          const senderInsert = await client.query<{ id: string }>(
            `INSERT INTO senders (
               user_id,
               email,
               name,
               hourly_limit,
               sending_mode,
               oauth_status
             )
             VALUES (
               $1,
               'demo-sender@sandbox.relayops.local',
               'RelayOps Sandbox Sender',
               25,
               'sandbox_capture',
               'none'
             )
             RETURNING id`,
            [guestUserId],
          );

          await seedGuestWorkspace(
            client,
            guestUserId,
            senderInsert.rows[0].id,
          );

          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        const token = signGuestToken({ guestUserId, exp: expiresAtMs });
        res.setHeader(
          "Set-Cookie",
          buildGuestSessionCookie(token, ttlMinutes * 60),
        );

        const quotas = await readGuestQuotas(guestUserId);
        const responseBody: GuestSessionStatus & { sampleLeads: string[] } = {
          userId: guestUserId,
          role: "guest",
          expiresAt: expiresAtIso,
          demoWindowSeconds: GUEST_DEMO_WINDOW_SECONDS,
          quotas,
          sampleLeads: SAMPLE_FICTIONAL_LEADS,
        };

        res.status(201).json(responseBody);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/guest/me",
    requireGuest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const quotas = await readGuestQuotas(auth.userId);
        const payload: GuestSessionStatus & { sampleLeads: string[] } = {
          userId: auth.userId,
          role: "guest",
          expiresAt: auth.expiresAt ?? new Date().toISOString(),
          demoWindowSeconds: GUEST_DEMO_WINDOW_SECONDS,
          quotas,
          sampleLeads: SAMPLE_FICTIONAL_LEADS,
        };
        res.json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/guest/demo-burst",
    requireGuest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const keys = getGuestQuotaKeys(auth.userId);

        const burstCheck = (await deps.redis.eval(
          HOURLY_RATE_LIMIT_LUA,
          1,
          keys.burst,
          GUEST_DEMO_BURST_LIMIT,
          86_400,
        )) as [number | string, number | string];

        if (Number(burstCheck[0]) !== 1) {
          res.status(429).json({
            error: `Guest 1-click distributed demo is limited to ${GUEST_DEMO_BURST_LIMIT} runs per session.`,
          });
          return;
        }

        const sender = await resolveCampaignSender(
          deps.pool,
          undefined,
          auth.userId,
          "guest",
        );
        if (!sender) {
          res.status(400).json({ error: "Guest sandbox sender not found" });
          return;
        }

        const recipients = Array.from(
          { length: 12 },
          (_, idx) => `demo-hr-${idx + 1}@acme-demo.example.com`,
        );

        const startAtMs = Date.now();
        const campaignInput = {
          name: "Distributed Burst Demo (12 Leads · 4/min Cap)",
          subject: "RelayOps Distributed Queue & Rate-Limit Live Proof",
          body: "Hello from the RelayOps Guest Sandbox!\n\nThis message was scheduled in a transactional Postgres batch, claimed idempotently by BullMQ, and governed by an atomic 60-second Redis Lua limiter.\n\nNo external email was dispatched.",
          recipients,
          startAt: new Date(startAtMs).toISOString(),
          delayMs: 1500,
          hourlyLimit: 4,
        };

        const client = await deps.pool.connect();
        let campaignRow: CampaignRow;
        let jobRows: EmailJobRow[];

        try {
          await client.query("BEGIN");
          const created = await insertCampaignAndJobsTx(
            client,
            sender,
            campaignInput,
            startAtMs,
          );
          campaignRow = created.campaignRow;
          jobRows = created.jobRows;
          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        await enqueueCreatedEmailJobs(jobRows, enqueue);

        res.status(201).json({
          campaign: mapCampaignRow(campaignRow),
          jobCount: jobRows.length,
          jobs: jobRows.map(mapEmailJobRow),
          demoWindowSeconds: GUEST_DEMO_WINDOW_SECONDS,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/guest/reset",
    requireGuest,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const sender = await resolveCampaignSender(
          deps.pool,
          undefined,
          auth.userId,
          "guest",
        );
        if (!sender) {
          res.status(400).json({ error: "Guest sandbox sender not found" });
          return;
        }

        // Remove non-active BullMQ jobs belonging to this guest before wiping Postgres rows
        const jobsRes = await deps.pool.query<{ id: string }>(
          `SELECT id
           FROM email_jobs
           WHERE user_id = $1 AND status IN ('scheduled', 'failed')`,
          [auth.userId],
        );

        await Promise.allSettled(
          jobsRes.rows.map(async (row) => {
            const queueJob = await getQueueJob(row.id);
            if (!queueJob) return;
            const state = await queueJob.getState();
            if (
              state === "waiting" ||
              state === "delayed" ||
              state === "prioritized" ||
              state === "failed"
            ) {
              await queueJob.remove();
            }
          }),
        );

        const client = await deps.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            "DELETE FROM sandbox_messages WHERE user_id = $1",
            [auth.userId],
          );
          await client.query("DELETE FROM agent_runs WHERE user_id = $1", [
            auth.userId,
          ]);
          await client.query("DELETE FROM email_jobs WHERE user_id = $1", [
            auth.userId,
          ]);
          await client.query("DELETE FROM campaigns WHERE user_id = $1", [
            auth.userId,
          ]);

          await seedGuestWorkspace(client, auth.userId, sender.id);
          await client.query("COMMIT");
        } catch (txErr) {
          await client.query("ROLLBACK");
          throw txErr;
        } finally {
          client.release();
        }

        const quotas = await readGuestQuotas(auth.userId);
        res.json({
          reset: true,
          quotas,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
