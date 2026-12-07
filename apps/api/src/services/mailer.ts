import nodemailer, { type Transporter } from "nodemailer";
import { logger } from "../lib/logger";

export interface SendEmailInput {
  from: string;
  to: string;
  subject: string;
  text: string;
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
