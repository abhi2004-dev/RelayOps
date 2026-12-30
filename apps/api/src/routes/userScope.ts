import type { Request } from "express";
import type { Pool } from "pg";
import { z } from "zod";

const UuidSchema = z.string().uuid();

export type ExplicitUserIdResult =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "ok"; userId: string };

/**
 * Extracts an explicit userId from `x-user-id` header or `userId` query param.
 * Only honored by server-side internal developer auth; ignored for guests.
 */
export function extractExplicitUserId(req: Request): ExplicitUserIdResult {
  const headerVal = req.header("x-user-id");
  const queryVal =
    typeof req.query.userId === "string" ? req.query.userId : undefined;
  const raw = (headerVal ?? queryVal)?.trim();

  if (!raw) {
    return { kind: "none" };
  }

  const parsed = UuidSchema.safeParse(raw);
  if (!parsed.success) {
    return { kind: "invalid" };
  }

  return { kind: "ok", userId: parsed.data };
}

/**
 * Resolves the active user ID strictly from `req.auth` set by `createAuthMiddleware`.
 * Never trusts client-supplied headers or query params without verified auth.
 */
export async function resolveScopedUserId(
  _pool: Pool,
  req: Request,
): Promise<{ status: 200; userId: string } | { status: 401; error: string }> {
  if (!req.auth?.userId) {
    return { status: 401, error: "Authentication required" };
  }
  return { status: 200, userId: req.auth.userId };
}
