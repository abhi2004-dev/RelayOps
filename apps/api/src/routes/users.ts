import crypto from "node:crypto";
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
import { requireDeveloper } from "../middleware/auth";
import { encryptSecret } from "../utils/tokenCrypto";

function isEmailAllowedForDeveloper(email: string): boolean {
  const raw = process.env.ALLOWED_DEV_EMAILS?.trim();
  if (!raw) return true;
  const allowed = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  const normalized = email.trim().toLowerCase();
  if (normalized === "demo@relayops.local") return true;
  return allowed.includes(normalized);
}

function timingSafeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function createUsersRouter(deps: { pool: Pool }): Router {
  const router = Router();

  router.post(
    "/users/sync",
    requireDeveloper,
    async (req: Request, res: Response, next: NextFunction) => {
      const parsed = SyncUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid user sync payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      const {
        email,
        name = null,
        googleId = null,
        refreshToken = null,
      } = parsed.data;

      if (!isEmailAllowedForDeveloper(email)) {
        res.status(403).json({
          error: "Forbidden: account is not in ALLOWED_DEV_EMAILS",
        });
        return;
      }

      if (refreshToken) {
        const expectedSecret =
          process.env.NEXTAUTH_SECRET?.trim() ||
          process.env.AUTH_SECRET?.trim();
        const providedSecret = req.header("x-internal-secret")?.trim() ?? "";

        if (
          !expectedSecret ||
          !providedSecret ||
          !timingSafeMatch(providedSecret, expectedSecret)
        ) {
          res.status(403).json({
            error: "Forbidden: invalid internal secret for OAuth token sync",
          });
          return;
        }
      }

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
          `SELECT
             id,
             user_id,
             email,
             name,
             hourly_limit,
             sending_mode,
             oauth_status,
             oauth_connected_at,
             (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
             created_at
           FROM senders
           WHERE user_id = $1
           ORDER BY created_at ASC
           LIMIT 1`,
          [userRow.id],
        );

        let senderRow = existingSender.rows[0];

        if (refreshToken) {
          const encryptedToken = encryptSecret(refreshToken);

          if (senderRow) {
            const updatedSender = await client.query<SenderRow>(
              `UPDATE senders
               SET email = $1,
                   name = COALESCE($2, name),
                   sending_mode = 'gmail_oauth',
                   oauth_status = 'connected',
                   oauth_refresh_token_enc = $3,
                   oauth_connected_at = NOW()
               WHERE id = $4
               RETURNING
                 id,
                 user_id,
                 email,
                 name,
                 hourly_limit,
                 sending_mode,
                 oauth_status,
                 oauth_connected_at,
                 (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
                 created_at`,
              [userRow.email, userRow.name, encryptedToken, senderRow.id],
            );
            senderRow = updatedSender.rows[0];
          } else {
            const insertedOAuthSender = await client.query<SenderRow>(
              `INSERT INTO senders (
                 user_id,
                 email,
                 name,
                 sending_mode,
                 oauth_status,
                 oauth_refresh_token_enc,
                 oauth_connected_at
               )
               VALUES ($1, $2, $3, 'gmail_oauth', 'connected', $4, NOW())
               RETURNING
                 id,
                 user_id,
                 email,
                 name,
                 hourly_limit,
                 sending_mode,
                 oauth_status,
                 oauth_connected_at,
                 (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
                 created_at`,
              [userRow.id, userRow.email, userRow.name, encryptedToken],
            );
            senderRow = insertedOAuthSender.rows[0];
          }
        } else if (!senderRow) {
          const defaultSenderEmail = isValidSenderEmail(process.env.SMTP_USER)
            ? process.env.SMTP_USER.trim()
            : "sender@relayops.local";

          const insertedSender = await client.query<SenderRow>(
            `INSERT INTO senders (user_id, email, name, sending_mode, oauth_status)
             VALUES ($1, $2, $3, 'smtp', 'none')
             RETURNING
               id,
               user_id,
               email,
               name,
               hourly_limit,
               sending_mode,
               oauth_status,
               oauth_connected_at,
               (oauth_refresh_token_enc IS NOT NULL) AS has_oauth_token,
               created_at`,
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
