import crypto from "node:crypto";
import type { Request } from "express";
import { logger } from "../lib/logger";

export const GUEST_SESSION_COOKIE_NAME = "relayops_guest_session";
export const DEV_SESSION_COOKIE_NAME = "relayops_dev_session";

let warnedFallbackSecret = false;

export function getSessionSigningSecret(): string {
  const configured =
    process.env.NEXTAUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (configured) {
    return configured;
  }

  if (!warnedFallbackSecret) {
    warnedFallbackSecret = true;
    logger.warn(
      "NEXTAUTH_SECRET/AUTH_SECRET is not set; using ephemeral development fallback for session HMAC signing",
    );
  }
  return "relayops-dev-session-secret";
}

export interface GuestTokenPayload {
  guestUserId: string;
  exp: number;
}

export interface DevTokenPayload {
  devUserId: string;
  exp: number;
}

function signPayload(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

function verifyPayload<T extends { exp?: unknown }>(token: string): T | null {
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return null;
  }

  const body = trimmed.slice(0, dotIdx);
  const providedSig = trimmed.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(body)
    .digest("base64url");

  const bufA = Buffer.from(providedSig, "utf8");
  const bufB = Buffer.from(expectedSig, "utf8");
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as T;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp)) {
      return null;
    }
    if (parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function signGuestToken(payload: GuestTokenPayload): string {
  return signPayload(payload);
}

export function verifyGuestToken(token: string): GuestTokenPayload | null {
  const parsed = verifyPayload<Partial<GuestTokenPayload>>(token);
  if (!parsed || typeof parsed.guestUserId !== "string" || !parsed.guestUserId) {
    return null;
  }
  return {
    guestUserId: parsed.guestUserId,
    exp: parsed.exp as number,
  };
}

export function signDevToken(
  devUserId: string,
  ttlMs = 24 * 60 * 60 * 1000,
): string {
  return signPayload({
    devUserId,
    exp: Date.now() + ttlMs,
  });
}

export function verifyDevToken(token: string): DevTokenPayload | null {
  const parsed = verifyPayload<Partial<DevTokenPayload>>(token);
  if (!parsed || typeof parsed.devUserId !== "string" || !parsed.devUserId) {
    return null;
  }
  return {
    devUserId: parsed.devUserId,
    exp: parsed.exp as number,
  };
}

export function parseCookies(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};

  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }

  return result;
}

export function buildGuestSessionCookie(
  token: string,
  maxAgeSeconds: number,
): string {
  const parts = [
    `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (process.env.NODE_ENV === "production") {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearGuestCookie(): string {
  return buildGuestSessionCookie("", 0);
}

export function getClientIp(req: Request): string {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  return ip.replace(/^::ffff:/, "");
}
