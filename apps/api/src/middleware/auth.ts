import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { Pool } from "pg";
import type { UserRole } from "@relayops/shared";
import { extractExplicitUserId } from "../routes/userScope";
import {
  DEV_SESSION_COOKIE_NAME,
  GUEST_SESSION_COOKIE_NAME,
  buildClearGuestCookie,
  parseCookies,
  verifyDevToken,
  verifyGuestToken,
} from "../utils/guestToken";

export interface AuthContext {
  userId: string;
  role: UserRole;
  expiresAt: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function hasValidInternalSecret(req: Request): boolean {
  const expectedSecret =
    process.env.NEXTAUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  const providedSecret = req.header("x-internal-secret")?.trim();
  if (!expectedSecret || !providedSecret) {
    return false;
  }
  return timingSafeEqualString(providedSecret, expectedSecret);
}

function hasValidAdminBasicAuth(req: Request): boolean {
  const expectedPass = process.env.BULL_BOARD_PASS?.trim();
  if (!expectedPass) return false;

  const expectedUser = process.env.BULL_BOARD_USER?.trim() || "admin";
  const authHeader = req.headers.authorization;
  if (!authHeader || !/^Basic\s+/i.test(authHeader)) {
    return false;
  }

  const encoded = authHeader.replace(/^Basic\s+/i, "").trim();
  const decoded = Buffer.from(encoded, "base64").toString("utf8");
  const separatorIndex = decoded.indexOf(":");
  if (separatorIndex === -1) return false;

  const suppliedUser = decoded.slice(0, separatorIndex);
  const suppliedPass = decoded.slice(separatorIndex + 1);

  return (
    timingSafeEqualString(suppliedUser, expectedUser) &&
    timingSafeEqualString(suppliedPass, expectedPass)
  );
}

function extractSignedDevToken(req: Request): string | null {
  const headerToken = req.header("x-dev-token")?.trim();
  if (headerToken) return headerToken;

  const authHeader = req.headers.authorization;
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, "").trim();
  }

  const cookies = parseCookies(req.headers.cookie);
  return cookies[DEV_SESSION_COOKIE_NAME] || null;
}

/**
 * Resolves `req.auth` strictly on the server:
 * 1. Verified Developer identity (`x-internal-secret`, admin Basic auth, or signed dev token)
 *    always takes precedence over any guest cookie.
 * 2. Otherwise, checks `relayops_guest_session` cookie and verifies the ephemeral guest row
 *    is still active and unexpired in PostgreSQL.
 * 3. Never trusts raw `x-user-id` / `body.role` / `body.senderId` without a verified credential.
 */
export function createAuthMiddleware(pool: Pool) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const cookies = parseCookies(req.headers.cookie);

      // 1a. Trusted internal/CLI developer caller
      if (hasValidInternalSecret(req) || hasValidAdminBasicAuth(req)) {
        const explicit = extractExplicitUserId(req);
        if (explicit.kind === "invalid") {
          res
            .status(400)
            .json({ error: "Invalid userId format; expected UUID" });
          return;
        }

        if (explicit.kind === "ok") {
          const userRes = await pool.query<{ id: string; role: string }>(
            "SELECT id, role FROM users WHERE id = $1 LIMIT 1",
            [explicit.userId],
          );
          const row = userRes.rows[0];
          if (!row) {
            res.status(404).json({ error: "Developer user not found" });
            return;
          }
          if (row.role !== "developer") {
            res
              .status(403)
              .json({ error: "Cannot assume guest identity via developer secret" });
            return;
          }
          req.auth = { userId: row.id, role: "developer", expiresAt: null };
          next();
          return;
        }

        const defaultDev = await pool.query<{ id: string }>(
          "SELECT id FROM users WHERE role = 'developer' ORDER BY created_at ASC LIMIT 1",
        );
        if (defaultDev.rows[0]) {
          req.auth = {
            userId: defaultDev.rows[0].id,
            role: "developer",
            expiresAt: null,
          };
          next();
          return;
        }

        // Allow internal /api/users/sync bootstrap when no developer row exists yet
        if (req.path === "/users/sync" && req.method === "POST") {
          req.auth = {
            userId: "00000000-0000-0000-0000-000000000000",
            role: "developer",
            expiresAt: null,
          };
          next();
          return;
        }

        res.status(404).json({ error: "No default developer user available" });
        return;
      }

      // 1b. Signed Developer Token (issued server-side by Next.js /api/users/sync or SSR)
      const rawDevToken = extractSignedDevToken(req);
      if (rawDevToken) {
        const verifiedDev = verifyDevToken(rawDevToken);
        if (verifiedDev) {
          const userRes = await pool.query<{ id: string; role: string }>(
            "SELECT id, role FROM users WHERE id = $1 LIMIT 1",
            [verifiedDev.devUserId],
          );
          const row = userRes.rows[0];
          if (row && row.role === "developer") {
            req.auth = { userId: row.id, role: "developer", expiresAt: null };
            next();
            return;
          }
        }
      }

      // 2. Ephemeral Guest Cookie
      const rawGuestCookie = cookies[GUEST_SESSION_COOKIE_NAME];
      if (rawGuestCookie) {
        const verifiedGuest = verifyGuestToken(rawGuestCookie);
        if (!verifiedGuest) {
          res.setHeader("Set-Cookie", buildClearGuestCookie());
          res.status(401).json({ error: "Guest session expired or invalid" });
          return;
        }

        const guestRes = await pool.query<{
          id: string;
          role: string;
          cleanup_state: string;
          expires_at: Date | string | null;
        }>(
          `SELECT id, role, cleanup_state, expires_at
           FROM users
           WHERE id = $1
           LIMIT 1`,
          [verifiedGuest.guestUserId],
        );
        const row = guestRes.rows[0];
        const expiresAtMs = row?.expires_at
          ? new Date(row.expires_at).getTime()
          : 0;

        if (
          !row ||
          row.role !== "guest" ||
          row.cleanup_state !== "active" ||
          expiresAtMs <= Date.now()
        ) {
          res.setHeader("Set-Cookie", buildClearGuestCookie());
          res.status(401).json({ error: "Guest session expired or invalid" });
          return;
        }

        req.auth = {
          userId: row.id,
          role: "guest",
          expiresAt: new Date(expiresAtMs).toISOString(),
        };
        next();
        return;
      }

      // 3. Unauthenticated request
      req.auth = undefined;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.auth) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  next();
}

export function requireDeveloper(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.auth) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  if (req.auth.role !== "developer") {
    res
      .status(403)
      .json({ error: "Forbidden: available only in Developer Mode" });
    return;
  }
  next();
}

export function requireGuest(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.auth) {
    res.status(401).json({ error: "Guest session required" });
    return;
  }
  if (req.auth.role !== "guest") {
    res.status(403).json({ error: "Endpoint is available only in Guest Mode" });
    return;
  }
  next();
}
