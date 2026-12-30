import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type { Pool } from "pg";
import { z } from "zod";
import {
  mapSandboxMessageRow,
  type SandboxMessageRow,
} from "../db/mappers";
import { requireAuth } from "../middleware/auth";

const UuidSchema = z.string().uuid();

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Math.min(Math.max(parsed, min), max);
}

export function createSandboxRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.get(
    "/sandbox/messages",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.userId;
        const limit = parseBoundedInt(req.query.limit, 50, 1, 200);
        const offset = parseBoundedInt(
          req.query.offset,
          0,
          0,
          Number.MAX_SAFE_INTEGER,
        );

        const rawCampaignId =
          typeof req.query.campaignId === "string" &&
          req.query.campaignId.trim() !== ""
            ? req.query.campaignId.trim()
            : undefined;

        if (rawCampaignId && !UuidSchema.safeParse(rawCampaignId).success) {
          res.status(400).json({ error: "Invalid campaignId format; expected UUID" });
          return;
        }

        const conditions = ["user_id = $1"];
        const params: unknown[] = [userId];

        if (rawCampaignId) {
          params.push(rawCampaignId);
          conditions.push(`campaign_id = $${params.length}`);
        }

        const whereClause = `WHERE ${conditions.join(" AND ")}`;

        const [countRes, rowsRes] = await Promise.all([
          deps.pool.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total FROM sandbox_messages ${whereClause}`,
            params,
          ),
          deps.pool.query<SandboxMessageRow>(
            `SELECT *
             FROM sandbox_messages
             ${whereClause}
             ORDER BY created_at DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset],
          ),
        ]);

        res.json({
          messages: rowsRes.rows.map(mapSandboxMessageRow),
          total: countRes.rows[0]?.total ?? 0,
          limit,
          offset,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/sandbox/messages/:emailJobId",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      const idCheck = UuidSchema.safeParse(req.params.emailJobId);
      if (!idCheck.success) {
        res.status(400).json({ error: "Invalid emailJobId format; expected UUID" });
        return;
      }

      try {
        const result = await deps.pool.query<SandboxMessageRow>(
          `SELECT *
           FROM sandbox_messages
           WHERE email_job_id = $1 AND user_id = $2
           LIMIT 1`,
          [idCheck.data, req.auth!.userId],
        );

        const row = result.rows[0];
        if (!row) {
          res.status(404).json({ error: "Sandbox message not found" });
          return;
        }

        res.json({ message: mapSandboxMessageRow(row) });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
