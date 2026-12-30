import crypto from "node:crypto";

export function signDevToken(
  devUserId: string,
  ttlMs = 24 * 60 * 60 * 1000,
): string | undefined {
  if (!devUserId) return undefined;
  const secret =
    process.env.NEXTAUTH_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    "relayops-dev-session-secret";
  const body = Buffer.from(
    JSON.stringify({ devUserId, exp: Date.now() + ttlMs }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", secret)
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}
