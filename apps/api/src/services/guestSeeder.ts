import type { PoolClient } from "pg";

export const SAMPLE_FICTIONAL_LEADS = [
  "maya.chen@orbital-fintech.example.com",
  "rohan.kapoor@vervepay.example.com",
  "elena.rostova@cloudscale.example.com",
  "marcus.vance@finledger.example.com",
  "ananya.iyer@relaygrid.example.com",
  "liam.oconnor@stackpulse.example.com",
  "maya.chen@orbital-fintech.example.com", // intentional duplicate for CSV deduplication demo
  "invalid-email-format", // intentional malformed lead for validation demo
  "sophia.patel@quantcore.example.com",
  "devon.brooks@metricflow.example.com",
  "hana.suzuki@nexapay.example.com",
  "carlos.mendez@auditops.example.com",
];

const INITIAL_SANDBOX_RECIPIENTS = [
  {
    recipient: "maya.chen@orbital-fintech.example.com",
    subject: "Scaling crash-safe outbound delivery at Orbital Fintech",
    body: "Hi Maya,\n\nWe saw Orbital Fintech expanding enterprise onboarding across APAC. RelayOps guarantees idempotent delivery with Redis Lua rate limiting and zero duplicate sends.\n\nBest,\nRelayOps Sandbox",
    latencyMs: 14,
  },
  {
    recipient: "rohan.kapoor@vervepay.example.com",
    subject: "Eliminating cron race conditions in VervePay notifications",
    body: "Hi Rohan,\n\nQuick note on how engineering teams replace brittle cron mailers with BullMQ delayed rollovers and PostgreSQL transactional claims.\n\nBest,\nRelayOps Sandbox",
    latencyMs: 19,
  },
  {
    recipient: "elena.rostova@cloudscale.example.com",
    subject: "Human-approved AI campaign drafting for CloudScale",
    body: "Hi Elena,\n\nRelayOps pairs multi-provider LLM drafting with mandatory human sign-off before any message enters the delivery queue.\n\nBest,\nRelayOps Sandbox",
    latencyMs: 16,
  },
  {
    recipient: "marcus.vance@finledger.example.com",
    subject: "Zero-loss Redis AOF recovery for regulated workflows",
    body: "Hi Marcus,\n\nOur 60-second reconciliation sweeper automatically recovers stale jobs across worker restarts without burning hourly quotas.\n\nBest,\nRelayOps Sandbox",
    latencyMs: 22,
  },
  {
    recipient: "ananya.iyer@relaygrid.example.com",
    subject: "Reply triage automation with confidence gating",
    body: "Hi Ananya,\n\nInbound replies below 75% confidence automatically route to human review, protecting high-value threads.\n\nBest,\nRelayOps Sandbox",
    latencyMs: 15,
  },
];

export async function seedGuestWorkspace(
  client: PoolClient,
  guestUserId: string,
  senderId: string,
): Promise<void> {
  const nowMs = Date.now();
  const startAtIso = new Date(nowMs - 5 * 60_000).toISOString();

  const campaignRes = await client.query<{ id: string }>(
    `INSERT INTO campaigns (
       user_id,
       sender_id,
       name,
       subject,
       body,
       start_at,
       delay_ms,
       hourly_limit,
       status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'completed')
     RETURNING id`,
    [
      guestUserId,
      senderId,
      "Engineering Outreach — Sample Batch",
      INITIAL_SANDBOX_RECIPIENTS[0].subject,
      INITIAL_SANDBOX_RECIPIENTS[0].body,
      startAtIso,
      1500,
      25,
    ],
  );
  const campaignId = campaignRes.rows[0].id;
  const fromAddress = "RelayOps Sandbox Sender <demo-sender@sandbox.relayops.local>";

  for (let i = 0; i < INITIAL_SANDBOX_RECIPIENTS.length; i += 1) {
    const item = INITIAL_SANDBOX_RECIPIENTS[i];
    const scheduledIso = new Date(nowMs - (5 - i) * 30_000).toISOString();
    const sentIso = new Date(nowMs - (5 - i) * 30_000 + item.latencyMs).toISOString();
    const syntheticMessageId = `<sandbox-seed-${campaignId.slice(0, 8)}-${i + 1}@sandbox.relayops.local>`;

    const jobRes = await client.query<{ id: string }>(
      `INSERT INTO email_jobs (
         campaign_id,
         user_id,
         sender_id,
         recipient,
         subject,
         body,
         scheduled_at,
         status,
         sent_at,
         message_id,
         attempts
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'sent', $8, $9, 1)
       RETURNING id`,
      [
        campaignId,
        guestUserId,
        senderId,
        item.recipient,
        item.subject,
        item.body,
        scheduledIso,
        sentIso,
        syntheticMessageId,
      ],
    );
    const emailJobId = jobRes.rows[0].id;

    const headersJson = {
      from: fromAddress,
      to: item.recipient,
      subject: item.subject,
      "message-id": syntheticMessageId,
      "x-relayops-delivery": "sandbox",
      "x-relayops-job-id": emailJobId,
      "mime-version": "1.0",
      "content-type": 'text/plain; charset="utf-8"',
    };

    const rawMime = [
      `From: ${fromAddress}`,
      `To: ${item.recipient}`,
      `Subject: ${item.subject}`,
      `Message-ID: ${syntheticMessageId}`,
      `X-RelayOps-Delivery: sandbox`,
      `X-RelayOps-Job-Id: ${emailJobId}`,
      `Date: ${new Date(sentIso).toUTCString()}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=utf-8`,
      `Content-Transfer-Encoding: 7bit`,
      ``,
      item.body,
    ].join("\n");

    await client.query(
      `INSERT INTO sandbox_messages (
         user_id,
         email_job_id,
         campaign_id,
         from_address,
         to_address,
         subject,
         text_body,
         raw_mime,
         headers_json,
         delivery_latency_ms
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)`,
      [
        guestUserId,
        emailJobId,
        campaignId,
        fromAddress,
        item.recipient,
        item.subject,
        item.body,
        rawMime,
        JSON.stringify(headersJson),
        item.latencyMs,
      ],
    );
  }
}
