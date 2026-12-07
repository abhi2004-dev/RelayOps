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
 * Resolves the active user ID for user-scoped endpoints, falling back to the
 * seeded default user when no explicit user ID is provided.
 */
export async function resolveScopedUserId(
  pool: Pool,
  req: Request,
): Promise<{ status: 200; userId: string } | { status: 400 | 404; error: string }> {
  const explicit = extractExplicitUserId(req);
  if (explicit.kind === "invalid") {
    return { status: 400, error: "Invalid userId format; expected UUID" };
  }

  if (explicit.kind === "ok") {
    const found = await pool.query<{ id: string }>(
      "SELECT id FROM users WHERE id = $1 LIMIT 1",
      [explicit.userId],
    );
    if (!found.rows[0]) {
      return { status: 404, error: "User not found" };
    }
    return { status: 200, userId: found.rows[0].id };
  }

  const fallback = await pool.query<{ id: string }>(
    "SELECT id FROM users ORDER BY created_at ASC LIMIT 1",
  );
  if (!fallback.rows[0]) {
    return { status: 404, error: "No default user available" };
  }

  return { status: 200, userId: fallback.rows[0].id };
}
