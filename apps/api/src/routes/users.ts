import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import type { Pool } from "pg";
import { SyncUserSchema } from "@relayops/shared";
import { isValidSenderEmail } from "../db/migrate";
import {
  mapSenderRow,
  mapUserRow,
  type SenderRow,
  type UserRow,
} from "../db/mappers";

export function createUsersRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.post(
    "/users/sync",
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = SyncUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid user sync payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      const { email, name = null, googleId = null } = parsed.data;
      const client = await deps.pool.connect();

      try {
        await client.query("BEGIN");

        let userRow: UserRow | undefined;
        if (googleId) {
          const byGoogle = await client.query<UserRow>(
            `UPDATE users
             SET email = $1,
                 name = COALESCE($2, name)
             WHERE google_id = $3
             RETURNING *`,
            [email, name, googleId],
          );
          userRow = byGoogle.rows[0];
        }

        if (!userRow) {
          const upserted = await client.query<UserRow>(
            `INSERT INTO users (email, name, google_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (email) DO UPDATE
               SET name = COALESCE(EXCLUDED.name, users.name),
                   google_id = COALESCE(EXCLUDED.google_id, users.google_id)
             RETURNING *`,
            [email, name, googleId],
          );
          userRow = upserted.rows[0];
        }

        const existingSender = await client.query<SenderRow>(
          `SELECT id, user_id, email, name, hourly_limit, created_at
           FROM senders
           WHERE user_id = $1
           ORDER BY created_at ASC
           LIMIT 1`,
          [userRow.id],
        );

        let senderRow = existingSender.rows[0];
        if (!senderRow) {
          const defaultSenderEmail = isValidSenderEmail(process.env.SMTP_USER)
            ? process.env.SMTP_USER.trim()
            : "sender@relayops.local";

          const insertedSender = await client.query<SenderRow>(
            `INSERT INTO senders (user_id, email, name)
             VALUES ($1, $2, $3)
             RETURNING id, user_id, email, name, hourly_limit, created_at`,
            [userRow.id, defaultSenderEmail, "Default Sender"],
          );
          senderRow = insertedSender.rows[0];
        }

        await client.query("COMMIT");

        res.status(200).json({
          user: mapUserRow(userRow),
          sender: mapSenderRow(senderRow),
        });
      } catch (err) {
        await client.query("ROLLBACK");
        next(err);
      } finally {
        client.release();
      }
    },
  );

  return router;
}
