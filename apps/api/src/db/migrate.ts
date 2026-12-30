import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { logger } from "../lib/logger";

const EmailAddressSchema = z.string().trim().email();

/**
 * Validates that a candidate email string is a valid email address and not a
 * template placeholder containing angle brackets (< or >).
 */
export function isValidSenderEmail(
  value: string | undefined,
): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.includes("<") || trimmed.includes(">")) {
    return false;
  }
  return EmailAddressSchema.safeParse(trimmed).success;
}

const MIGRATION_LOCK_KEY = 4_815_162_342;

interface Migration {
  version: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: "001_init",
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE NOT NULL,
        name TEXT,
        google_id TEXT UNIQUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS senders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        name TEXT,
        hourly_limit INT NOT NULL DEFAULT 50,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS campaigns (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        sender_id UUID REFERENCES senders(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        start_at TIMESTAMPTZ NOT NULL,
        delay_ms INT NOT NULL DEFAULT 2000,
        hourly_limit INT NOT NULL DEFAULT 50,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS email_jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        campaign_id UUID REFERENCES campaigns(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        sender_id UUID REFERENCES senders(id) ON DELETE CASCADE,
        recipient TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        scheduled_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'scheduled',
        sent_at TIMESTAMPTZ,
        message_id TEXT,
        preview_url TEXT,
        last_error TEXT,
        attempts INT NOT NULL DEFAULT 0,
        search_vector tsvector GENERATED ALWAYS AS (
          to_tsvector(
            'english',
            coalesce(recipient, '') || ' ' || coalesce(subject, '') || ' ' || coalesce(body, '')
          )
        ) STORED,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS slack_connections (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        webhook_url TEXT NOT NULL,
        channel_name TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_email_jobs_status_scheduled
        ON email_jobs (status, scheduled_at);

      CREATE INDEX IF NOT EXISTS idx_email_jobs_campaign
        ON email_jobs (campaign_id);

      CREATE INDEX IF NOT EXISTS idx_email_jobs_search
        ON email_jobs USING GIN (search_vector);
    `,
  },
  {
    version: "002_agent_runs",
    sql: `
      CREATE TABLE IF NOT EXISTS agent_runs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        run_type TEXT NOT NULL,
        prompt TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval',
        tool_trace JSONB NOT NULL DEFAULT '[]'::jsonb,
        draft_payload JSONB,
        input_tokens INT NOT NULL DEFAULT 0,
        output_tokens INT NOT NULL DEFAULT 0,
        estimated_cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
        campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
        error TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_agent_runs_user_created
        ON agent_runs (user_id, created_at DESC);
    `,
  },
  {
    version: "003_sender_oauth",
    sql: `
      ALTER TABLE senders
        ADD COLUMN IF NOT EXISTS sending_mode TEXT NOT NULL DEFAULT 'smtp',
        ADD COLUMN IF NOT EXISTS oauth_refresh_token_enc TEXT,
        ADD COLUMN IF NOT EXISTS oauth_connected_at TIMESTAMPTZ;
    `,
  },
  {
    version: "004_guest_sandbox_mode",
    sql: `
      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'developer',
        ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS cleanup_state TEXT NOT NULL DEFAULT 'active';

      CREATE INDEX IF NOT EXISTS idx_users_guest_cleanup
        ON users (role, cleanup_state, expires_at);

      ALTER TABLE senders
        ADD COLUMN IF NOT EXISTS oauth_status TEXT NOT NULL DEFAULT 'connected';

      CREATE TABLE IF NOT EXISTS sandbox_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email_job_id UUID UNIQUE NOT NULL REFERENCES email_jobs(id) ON DELETE CASCADE,
        campaign_id UUID REFERENCES campaigns(id) ON DELETE CASCADE,
        from_address TEXT NOT NULL,
        to_address TEXT NOT NULL,
        subject TEXT NOT NULL,
        text_body TEXT NOT NULL,
        raw_mime TEXT NOT NULL,
        headers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        delivery_latency_ms INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_sandbox_messages_user_created
        ON sandbox_messages (user_id, created_at DESC);
    `,
  },
];

async function seedDefaults(client: PoolClient): Promise<void> {
  const existingUser = await client.query<{ id: string }>(
    "SELECT id FROM users WHERE role = 'developer' ORDER BY created_at ASC LIMIT 1",
  );

  let defaultUserId = existingUser.rows[0]?.id;

  if (!defaultUserId) {
    const insertedUser = await client.query<{ id: string }>(
      `INSERT INTO users (email, name)
       VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING id`,
      ["demo@relayops.local", "Demo User"],
    );
    defaultUserId = insertedUser.rows[0].id;
    logger.info({ email: "demo@relayops.local" }, "Seeded default user");
  }

  const rawSmtpUser = process.env.SMTP_USER;
  const validSmtpEmail = isValidSenderEmail(rawSmtpUser)
    ? rawSmtpUser.trim()
    : null;

  if (rawSmtpUser && !validSmtpEmail) {
    logger.warn(
      { smtpUser: rawSmtpUser },
      "Ignoring invalid or placeholder SMTP_USER during sender seeding",
    );
  }

  const existingSender = await client.query<{ id: string; email: string }>(
    `SELECT s.id, s.email
     FROM senders s
     JOIN users u ON u.id = s.user_id
     WHERE u.role = 'developer'
     ORDER BY s.created_at ASC
     LIMIT 1`,
  );

  if (existingSender.rows.length === 0) {
    const senderEmail = validSmtpEmail ?? "sender@relayops.local";
    await client.query(
      `INSERT INTO senders (user_id, email, name)
       VALUES ($1, $2, $3)`,
      [defaultUserId, senderEmail, "Default Sender"],
    );
    logger.info({ email: senderEmail }, "Seeded default sender");
  } else {
    const currentSender = existingSender.rows[0];
    const isStaleOrInvalid =
      currentSender.email === "sender@relayops.local" ||
      !isValidSenderEmail(currentSender.email);

    if (
      isStaleOrInvalid &&
      validSmtpEmail &&
      currentSender.email !== validSmtpEmail
    ) {
      await client.query("UPDATE senders SET email = $1 WHERE id = $2", [
        validSmtpEmail,
        currentSender.id,
      ]);
      logger.info(
        {
          senderId: currentSender.id,
          previousEmail: currentSender.email,
          email: validSmtpEmail,
        },
        "Synced default sender email from SMTP_USER",
      );
    }
  }
}

/**
 * Acquires a Postgres advisory lock, applies pending TypeScript-defined SQL migrations
 * tracked in schema_migrations, and idempotently seeds default user/sender records.
 */
export async function runMigrations(pool: Pool): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedResult = await client.query<{ version: string }>(
      "SELECT version FROM schema_migrations",
    );
    const appliedVersions = new Set(appliedResult.rows.map((r) => r.version));

    for (const migration of MIGRATIONS) {
      if (appliedVersions.has(migration.version)) {
        continue;
      }

      logger.info({ version: migration.version }, "Applying database migration");
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query(
          "INSERT INTO schema_migrations (version) VALUES ($1)",
          [migration.version],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }

    await seedDefaults(client);
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    } catch (unlockErr) {
      logger.warn({ err: unlockErr }, "Failed to release migration advisory lock");
    }
    client.release();
  }
}
