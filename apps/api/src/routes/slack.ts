import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type { Pool } from "pg";
import { SaveSlackConnectionSchema } from "@relayops/shared";
import {
  mapSlackConnectionRow,
  type SlackConnectionRow,
} from "../db/mappers";
import { requireDeveloper } from "../middleware/auth";
import { resolveScopedUserId } from "./userScope";

export function createSlackRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.get(
    "/integrations/slack",
    requireDeveloper,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const resolved = await resolveScopedUserId(deps.pool, req);
        if (resolved.status !== 200) {
          res.status(resolved.status).json({ error: resolved.error });
          return;
        }

        const result = await deps.pool.query<SlackConnectionRow>(
          `SELECT id, user_id, webhook_url, channel_name, created_at
           FROM slack_connections
           WHERE user_id = $1
           LIMIT 1`,
          [resolved.userId],
        );

        res.json({
          connection: result.rows[0]
            ? mapSlackConnectionRow(result.rows[0])
            : null,
          hasEnvFallback: Boolean(process.env.SLACK_WEBHOOK_URL?.trim()),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/integrations/slack",
    requireDeveloper,
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = SaveSlackConnectionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid Slack webhook payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      try {
        const resolved = await resolveScopedUserId(deps.pool, req);
        if (resolved.status !== 200) {
          res.status(resolved.status).json({ error: resolved.error });
          return;
        }

        const { webhookUrl, channelName = null } = parsed.data;
        const result = await deps.pool.query<SlackConnectionRow>(
          `INSERT INTO slack_connections (user_id, webhook_url, channel_name)
           VALUES ($1, $2, $3)
           ON CONFLICT (user_id) DO UPDATE
             SET webhook_url = EXCLUDED.webhook_url,
                 channel_name = EXCLUDED.channel_name
           RETURNING id, user_id, webhook_url, channel_name, created_at`,
          [resolved.userId, webhookUrl, channelName],
        );

        res.status(200).json({
          connection: mapSlackConnectionRow(result.rows[0]),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/integrations/slack",
    requireDeveloper,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const resolved = await resolveScopedUserId(deps.pool, req);
        if (resolved.status !== 200) {
          res.status(resolved.status).json({ error: resolved.error });
          return;
        }

        await deps.pool.query(
          "DELETE FROM slack_connections WHERE user_id = $1",
          [resolved.userId],
        );

        res.json({ deleted: true });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/integrations/slack/test",
    requireDeveloper,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const resolved = await resolveScopedUserId(deps.pool, req);
        if (resolved.status !== 200) {
          res.status(resolved.status).json({ error: resolved.error });
          return;
        }

        const result = await deps.pool.query<{ webhook_url: string }>(
          `SELECT webhook_url
           FROM slack_connections
           WHERE user_id = $1
           LIMIT 1`,
          [resolved.userId],
        );

        const webhookUrl =
          result.rows[0]?.webhook_url?.trim() ||
          process.env.SLACK_WEBHOOK_URL?.trim();

        if (!webhookUrl) {
          res.status(400).json({ error: "No Slack webhook URL configured" });
          return;
        }

        const response = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: "RelayOps test alert: Slack rate-limit notifications are active.",
          }),
        });

        if (!response.ok) {
          res.status(502).json({
            error: `Slack webhook responded with status ${response.status}`,
          });
          return;
        }

        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
