import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "../lib/logger";
import { decryptSecret } from "../utils/tokenCrypto";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GMAIL_SEND_URL =
  "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

export interface SendEmailInput {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface SendGmailOAuthInput {
  fromEmail: string;
  fromName?: string | null;
  to: string;
  subject: string;
  body: string;
  refreshTokenEnc: string;
}

export interface SendEmailResult {
  messageId: string;
  previewUrl: string | null;
}

let transporterPromise: Promise<Transporter> | null = null;

const POOL_OPTIONS = {
  pool: true,
  maxConnections: 1,
  maxMessages: 100,
  rateDelta: 1000,
  rateLimit: 2,
} as const;

async function buildTransporter(): Promise<Transporter> {
  const smtpUser = process.env.SMTP_USER?.trim();

  if (smtpUser) {
    const port = Number(process.env.SMTP_PORT) || 587;
    const host = process.env.SMTP_HOST?.trim() || "smtp.ethereal.email";
    const pass = process.env.SMTP_PASS ?? "";

    logger.info({ host, port, user: smtpUser }, "Configured pooled SMTP transporter");

    return nodemailer.createTransport({
      ...POOL_OPTIONS,
      host,
      port,
      secure: port === 465,
      auth: {
        user: smtpUser,
        pass,
      },
    });
  }

  const testAccount = await nodemailer.createTestAccount();
  logger.info(
    { host: testAccount.smtp.host, port: testAccount.smtp.port, user: testAccount.user },
    "SMTP_USER not set; initialized pooled Nodemailer Ethereal test account",
  );

  return nodemailer.createTransport({
    ...POOL_OPTIONS,
    host: testAccount.smtp.host,
    port: testAccount.smtp.port,
    secure: testAccount.smtp.secure,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass,
    },
  });
}

function getTransporter(): Promise<Transporter> {
  if (!transporterPromise) {
    transporterPromise = buildTransporter().catch((err) => {
      transporterPromise = null;
      throw err;
    });
  }
  return transporterPromise;
}

/**
 * Sends an email via Nodemailer using configured SMTP credentials or an Ethereal
 * test account fallback in development.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  const transporter = await getTransporter();
  const info = await transporter.sendMail({
    from: input.from,
    to: input.to,
    subject: input.subject,
    text: input.text,
  });

  const preview = nodemailer.getTestMessageUrl(info);
  return {
    messageId: info.messageId,
    previewUrl: typeof preview === "string" ? preview : null,
  };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeRfc2047Utf8(value: string): string {
  const clean = sanitizeHeaderValue(value);
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildRfc2822MimeMessage(input: {
  fromEmail: string;
  fromName?: string | null;
  to: string;
  subject: string;
  body: string;
}): string {
  const safeFromEmail = sanitizeHeaderValue(input.fromEmail);
  const safeFromName = input.fromName ? sanitizeHeaderValue(input.fromName) : "";
  const fromHeader = safeFromName
    ? `${encodeRfc2047Utf8(safeFromName)} <${safeFromEmail}>`
    : safeFromEmail;
  const toHeader = sanitizeHeaderValue(input.to);
  const subjectHeader = encodeRfc2047Utf8(input.subject);
  const normalizedBody = input.body.replace(/\r?\n/g, "\r\n");

  return [
    `From: ${fromHeader}`,
    `To: ${toHeader}`,
    `Subject: ${subjectHeader}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    normalizedBody,
  ].join("\r\n");
}

/**
 * Sends an email directly from a user's connected Google account using the
 * Gmail REST API (`gmail.send` scope) and an encrypted refresh token.
 */
export async function sendViaGmailOAuth(
  input: SendGmailOAuthInput,
  deps: { fetchFn?: typeof fetch } = {},
): Promise<SendEmailResult> {
  const fetchFn = deps.fetchFn ?? fetch;
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();

  if (!clientId || !clientSecret) {
    throw new Error(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured for Gmail OAuth sending",
    );
  }

  const refreshToken = decryptSecret(input.refreshTokenEnc);

  const tokenResponse = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    }).toString(),
  });

  if (!tokenResponse.ok) {
    const errText = await tokenResponse.text().catch(() => "");
    throw new Error(
      `Google OAuth token refresh failed (${tokenResponse.status}): ${errText || tokenResponse.statusText}`,
    );
  }

  const tokenJson = (await tokenResponse.json()) as {
    access_token?: string;
  };
  if (!tokenJson.access_token) {
    throw new Error("Google OAuth token response missing access_token");
  }

  const mime = buildRfc2822MimeMessage({
    fromEmail: input.fromEmail,
    fromName: input.fromName,
    to: input.to,
    subject: input.subject,
    body: input.body,
  });

  const raw = Buffer.from(mime, "utf8").toString("base64url");

  const sendResponse = await fetchFn(GMAIL_SEND_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tokenJson.access_token}`,
    },
    body: JSON.stringify({ raw }),
  });

  if (!sendResponse.ok) {
    const errText = await sendResponse.text().catch(() => "");
    throw new Error(
      `Gmail API send failed (${sendResponse.status}): ${errText || sendResponse.statusText}`,
    );
  }

  const sendJson = (await sendResponse.json()) as { id?: string };
  if (!sendJson.id) {
    throw new Error("Gmail API send response missing message id");
  }

  return {
    messageId: sendJson.id,
    previewUrl: null,
  };
}

/**
 * Closes the cached Nodemailer transporter if initialized.
 */
export async function closeMailer(): Promise<void> {
  if (!transporterPromise) return;
  try {
    const transporter = await transporterPromise;
    transporter.close();
  } catch {
    // Ignore errors if transporter initialization failed
  } finally {
    transporterPromise = null;
  }
}
