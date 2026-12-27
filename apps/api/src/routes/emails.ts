import { Router, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { EmailStatusSchema } from "@relayops/shared";
import { mapEmailJobRow, type EmailJobRow } from "../db/mappers";
import { extractExplicitUserId } from "./userScope";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function parseBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === undefined) return fallback;
  const str = typeof raw === "string" ? raw : "";
  if (!/^\d+$/.test(str)) return null;
  const parsed = Number.parseInt(str, 10);
  return Math.min(Math.max(parsed, min), max);
}

export function createEmailsRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.get(
    "/emails",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rawStatus =
          typeof req.query.status === "string" && req.query.status.trim() !== ""
            ? req.query.status.trim()
            : undefined;

        if (rawStatus !== undefined) {
          const parsedStatus = EmailStatusSchema.safeParse(rawStatus);
          if (!parsedStatus.success) {
            res.status(400).json({
              error:
                "Invalid status filter. Expected one of: scheduled, processing, sent, failed, cancelled.",
            });
            return;
          }
        }

        const limit = parseBoundedInt(
          req.query.limit,
          DEFAULT_LIMIT,
          1,
          MAX_LIMIT,
        );
        const offset = parseBoundedInt(
          req.query.offset,
          0,
          0,
          Number.MAX_SAFE_INTEGER,
        );

        if (limit === null || offset === null) {
          res.status(400).json({
            error: "Invalid pagination parameters. limit and offset must be non-negative integers.",
          });
          return;
        }

        const q =
          typeof req.query.q === "string" && req.query.q.trim() !== ""
            ? req.query.q.trim()
            : undefined;

        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res.status(400).json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        const conditions: string[] = [];
        const params: unknown[] = [];

        if (explicit.kind === "ok") {
          params.push(explicit.userId);
          conditions.push(`user_id = $${params.length}`);
        }

        if (rawStatus !== undefined) {
          params.push(rawStatus);
          conditions.push(`status = $${params.length}`);
        }

        if (q !== undefined) {
          params.push(q);
          const ftsIndex = params.length;
          params.push(`%${escapeLikePattern(q)}%`);
          const likeIndex = params.length;
          conditions.push(
            `(search_vector @@ plainto_tsquery('english', $${ftsIndex}) OR recipient ILIKE $${likeIndex} ESCAPE '\\')`,
          );
        }

        const whereClause =
          conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

        const countResult = await deps.pool.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM email_jobs ${whereClause}`,
          params,
        );

        const dataParams = [...params, limit, offset];
        const limitIndex = params.length + 1;
        const offsetIndex = params.length + 2;

        const rowsResult = await deps.pool.query<EmailJobRow>(
          `SELECT
             id,
             campaign_id,
             user_id,
             sender_id,
             recipient,
             subject,
             body,
             scheduled_at,
             status,
             sent_at,
             message_id,
             preview_url,
             last_error,
             attempts,
             created_at,
             updated_at
           FROM email_jobs
           ${whereClause}
           ORDER BY scheduled_at ASC, created_at DESC
           LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
          dataParams,
        );

        res.json({
          emails: rowsResult.rows.map(mapEmailJobRow),
          total: countResult.rows[0]?.total ?? 0,
          limit,
          offset,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
