import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  enrollments,
  messages,
  prospectEvents,
  prospects,
  sequences,
  sequenceSteps,
  suppressions,
  threads,
  users,
  webhookEvents,
  workspaceCredentials,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { seedWorkspaceTaxonomy } from "../../src/db/seed";
import { encryptSecret } from "../../src/server/crypto/vault";
import {
  clearMockSentEmails,
  getMockSentEmails,
  registerMockReceivedEmail,
} from "../../src/server/email/resend";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";
import { createSessionForUser } from "../../src/server/middleware/session";
import {
  signSvixPayload,
  verifySvixSignature,
} from "../../src/server/routes/webhooks";

const TEST_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const TEST_TRACKING_SECRET = "test-tracking-secret-for-webhooks-inbox";
const WS_A_WEBHOOK_SECRET = "whsec_dGVzdC13b3Jrc3BhY2UtYS13ZWJob29rLXNlY3JldA==";
const WS_B_WEBHOOK_SECRET = "whsec_dGVzdC13b3Jrc3BhY2UtYi13ZWJob29rLXNlY3JldA==";

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    APP_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    TRACKING_SECRET: TEST_TRACKING_SECRET,
    MOCK_PROVIDERS: "true",
    SEQUENCE_WORKFLOW: undefined as unknown as Workflow,
    ...overrides,
  };
}

async function resetTables() {
  await applyMigrations(env.DB);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webhook_events"),
    env.DB.prepare("DELETE FROM suppressions"),
    env.DB.prepare("DELETE FROM messages"),
    env.DB.prepare("DELETE FROM threads"),
    env.DB.prepare("DELETE FROM enrollments"),
    env.DB.prepare("DELETE FROM sequence_steps"),
    env.DB.prepare("DELETE FROM sequences"),
    env.DB.prepare("DELETE FROM offers"),
    env.DB.prepare("DELETE FROM audit_logs"),
    env.DB.prepare("DELETE FROM prospect_events"),
    env.DB.prepare("DELETE FROM prospect_services"),
    env.DB.prepare("DELETE FROM prospect_opportunities"),
    env.DB.prepare("DELETE FROM prospects"),
    env.DB.prepare("DELETE FROM business_types"),
    env.DB.prepare("DELETE FROM industries"),
    env.DB.prepare("DELETE FROM invitations"),
    env.DB.prepare("DELETE FROM workspace_credentials"),
    env.DB.prepare("DELETE FROM workspace_members"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM users"),
  ]);
  clearMockSentEmails();
}

interface TestActor {
  userId: string;
  workspaceId: string;
  cookie: string;
}

async function seedWorkspace(
  wsId: string,
  slug: string,
  name: string,
  opts?: {
    sendingEnabled?: boolean;
    dailySendCap?: number;
    hourlySendCap?: number;
    domain?: string;
    inboundDomain?: string;
    webhookSecret?: string | null;
  },
): Promise<{
  owner: TestActor;
  admin: TestActor;
  member: TestActor;
}> {
  const db = createDb(env.DB);

  await db.insert(workspaces).values({
    id: wsId,
    name,
    slug,
    sendingEnabled: opts?.sendingEnabled ?? true,
    dailySendCap: opts?.dailySendCap ?? 50,
    hourlySendCap: opts?.hourlySendCap ?? 15,
    domain: opts?.domain ?? "agency.com",
    inboundDomain: opts?.inboundDomain ?? "reply.agency.com",
    domainVerifiedAt: "2026-12-01T00:00:00.000Z",
    timezone: "UTC",
    sendWindowStart: "08:30",
    sendWindowEnd: "17:30",
  });

  await seedWorkspaceTaxonomy(db, wsId);

  if (opts?.webhookSecret !== null) {
    const secret = opts?.webhookSecret ?? WS_A_WEBHOOK_SECRET;
    const enc = await encryptSecret(secret, TEST_ENCRYPTION_KEY);
    await db.insert(workspaceCredentials).values({
      id: `cred_${wsId}_wh`,
      workspaceId: wsId,
      kind: "RESEND_WEBHOOK_SECRET",
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      maskedPreview: enc.maskedPreview,
    });
  }

  const ownerId = `usr_${wsId}_owner`;
  const adminId = `usr_${wsId}_admin`;
  const memberId = `usr_${wsId}_member`;

  await db.insert(users).values([
    {
      id: ownerId,
      name: "Sam Owner",
      email: `sam@${slug}.test`,
      emailVerified: true,
    },
    {
      id: adminId,
      name: "Alex Admin",
      email: `alex@${slug}.test`,
      emailVerified: true,
    },
    {
      id: memberId,
      name: "Jordan Member",
      email: `jordan@${slug}.test`,
      emailVerified: true,
    },
  ]);

  const domain = opts?.domain ?? "agency.com";
  await db.insert(workspaceMembers).values([
    {
      id: `wm_${wsId}_owner`,
      workspaceId: wsId,
      userId: ownerId,
      role: "OWNER",
      senderName: "Sam",
      senderEmail: `sam@${domain}`,
      status: "ACTIVE",
    },
    {
      id: `wm_${wsId}_admin`,
      workspaceId: wsId,
      userId: adminId,
      role: "ADMIN",
      senderName: "Alex",
      senderEmail: `alex@${domain}`,
      status: "ACTIVE",
    },
    {
      id: `wm_${wsId}_member`,
      workspaceId: wsId,
      userId: memberId,
      role: "MEMBER",
      senderName: "Jordan",
      senderEmail: `jordan@${domain}`,
      status: "ACTIVE",
    },
  ]);

  const ownerSes = await createSessionForUser(db, ownerId, wsId);
  const adminSes = await createSessionForUser(db, adminId, wsId);
  const memberSes = await createSessionForUser(db, memberId, wsId);

  return {
    owner: {
      userId: ownerId,
      workspaceId: wsId,
      cookie: `oos_session=${ownerSes.token}`,
    },
    admin: {
      userId: adminId,
      workspaceId: wsId,
      cookie: `oos_session=${adminSes.token}`,
    },
    member: {
      userId: memberId,
      workspaceId: wsId,
      cookie: `oos_session=${memberSes.token}`,
    },
  };
}

async function seedContactedProspectWithThread(opts: {
  workspaceId: string;
  ownerUserId: string;
  prospectId?: string;
  email?: string;
  businessName?: string;
  stage?: string;
  threadId?: string;
  providerMessageId?: string;
}) {
  const db = createDb(env.DB);
  const prospectId = opts.prospectId ?? "pros_001";
  const email = opts.email ?? "owner@brightsmile.co.uk";
  const threadId = opts.threadId ?? "thr_001";
  const providerMessageId = opts.providerMessageId ?? "re_sent_001";
  const seqId = `seq_${prospectId}`;
  const stepId = `stp_${prospectId}_1`;
  const enrollmentId = `enr_${prospectId}`;
  const messageId = `msg_${prospectId}_out_1`;
  const nowIso = "2026-12-28T10:00:00.000Z";

  await db.insert(prospects).values({
    id: prospectId,
    workspaceId: opts.workspaceId,
    businessName: opts.businessName ?? "Bright Smile Dental",
    contactName: "Dr. Sarah Jones",
    contactEmail: email,
    contactEmailNormalized: email.toLowerCase(),
    contactRole: "OWNER",
    contactQuality: "VERIFIED",
    contactability: "OK",
    fit: "STRONG",
    priority: "HIGH",
    stage: opts.stage ?? "CONTACTED",
    ownerUserId: opts.ownerUserId,
  });

  await db.insert(sequences).values({
    id: seqId,
    workspaceId: opts.workspaceId,
    name: "Dental Outreach",
    status: "ACTIVE",
  });

  await db.insert(sequenceSteps).values({
    id: stepId,
    workspaceId: opts.workspaceId,
    sequenceId: seqId,
    stepOrder: 1,
    delayDays: 0,
    channel: "EMAIL",
    subjectTemplate: "Quick idea for {{businessName}}",
    bodyTemplate: "Hi {{firstName}}, noticed a conversion opportunity.",
  });

  await db.insert(enrollments).values({
    id: enrollmentId,
    workspaceId: opts.workspaceId,
    sequenceId: seqId,
    prospectId,
    status: "ACTIVE",
    currentStepOrder: 2,
    enrolledByUserId: opts.ownerUserId,
    enrolledAt: nowIso,
  });

  await db.insert(threads).values({
    id: threadId,
    workspaceId: opts.workspaceId,
    prospectId,
    enrollmentId,
    assignedUserId: opts.ownerUserId,
    subject: "Quick idea for Bright Smile Dental",
    contactEmail: email,
    contactEmailNormalized: email.toLowerCase(),
    status: "WAITING",
    lastMessageAt: nowIso,
    lastMessagePreview: "Hi Dr., noticed a conversion opportunity.",
    unreadCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  await db.insert(messages).values({
    id: messageId,
    workspaceId: opts.workspaceId,
    threadId,
    prospectId,
    enrollmentId,
    sequenceStepId: stepId,
    direction: "OUTBOUND",
    channel: "EMAIL",
    fromEmail: "sam@agency.com",
    toEmail: email,
    subject: "Quick idea for Bright Smile Dental",
    bodyText: "Hi Dr. Sarah, noticed a conversion opportunity.",
    bodyHtml: "<p>Hi Dr. Sarah, noticed a conversion opportunity.</p>",
    providerMessageId,
    messageIdHeader: `<${providerMessageId}@agency.com>`,
    status: "SENT",
    sentAt: nowIso,
    createdAt: nowIso,
  });

  return { prospectId, enrollmentId, threadId, messageId, providerMessageId, email };
}

async function postSignedWebhook(opts: {
  workspaceId: string;
  secret: string;
  svixId: string;
  payload: Record<string, unknown>;
  timestampSec?: number;
  signatureOverride?: string;
  testEnv?: Env;
}) {
  const rawBody = JSON.stringify(opts.payload);
  const ts = String(opts.timestampSec ?? Math.floor(Date.now() / 1000));
  const sig =
    opts.signatureOverride ??
    (await signSvixPayload(rawBody, opts.svixId, ts, opts.secret));

  return app.request(
    `/webhooks/resend/${opts.workspaceId}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "svix-id": opts.svixId,
        "svix-timestamp": ts,
        "svix-signature": sig,
      },
      body: rawBody,
    },
    opts.testEnv ?? makeTestEnv(),
  );
}

describe("Task 8: Resend Webhooks, Delivery Events & Shared Reply Inbox", () => {
  beforeEach(async () => {
    await resetTables();
  });

  it("verifies Svix signatures in constant time and rejects missing, invalid, wrong-workspace, or expired (>5 min) signatures with 401", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A", {
      webhookSecret: WS_A_WEBHOOK_SECRET,
    });
    await seedWorkspace("ws_b", "ws-b", "Agency B", {
      webhookSecret: WS_B_WEBHOOK_SECRET,
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ type: "email.opened", data: { email_id: "re_x" } });
    const validSig = await signSvixPayload(
      body,
      "msg_svix_1",
      String(nowSec),
      WS_A_WEBHOOK_SECRET,
    );

    // Direct helper verification: supports multi-token rotation headers
    expect(
      await verifySvixSignature(
        body,
        {
          svixId: "msg_svix_1",
          svixTimestamp: String(nowSec),
          svixSignature: `v1,aW52YWxpZHNpZ25hdHVyZQ== ${validSig}`,
        },
        WS_A_WEBHOOK_SECRET,
        nowSec,
      ),
    ).toBe(true);

    // Missing Svix headers -> 401
    const missingRes = await app.request(
      `/webhooks/resend/${wsA.owner.workspaceId}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      },
      makeTestEnv(),
    );
    expect(missingRes.status).toBe(401);

    // Invalid signature -> 401
    const invalidRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_bad_sig",
      payload: { type: "email.opened", data: { email_id: "re_x" } },
      signatureOverride: "v1,bm90LWEtdmFsaWQtc2lnbmF0dXJl",
    });
    expect(invalidRes.status).toBe(401);

    // Wrong workspace secret -> 401
    const wrongWsSecretRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_B_WEBHOOK_SECRET,
      svixId: "svix_wrong_ws",
      payload: { type: "email.opened", data: { email_id: "re_x" } },
    });
    expect(wrongWsSecretRes.status).toBe(401);

    // Non-existent workspace -> uniform 401
    const missingWsRes = await postSignedWebhook({
      workspaceId: "ws_nonexistent",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_missing_ws",
      payload: { type: "email.opened", data: { email_id: "re_x" } },
    });
    expect(missingWsRes.status).toBe(401);

    // Expired timestamp (>5 min old) -> 401
    const expiredRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_expired",
      payload: { type: "email.opened", data: { email_id: "re_x" } },
      timestampSec: nowSec - 305,
    });
    expect(expiredRes.status).toBe(401);

    // Future timestamp (>5 min ahead) -> 401
    const futureRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_future",
      payload: { type: "email.opened", data: { email_id: "re_x" } },
      timestampSec: nowSec + 305,
    });
    expect(futureRes.status).toBe(401);
  });

  it("handles email.received via Resend Receiving API, transitions CONTACTED->REPLIED, stops enrollment, and is idempotent on replay (Review Focus #1)", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A");
    const seeded = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
    });

    const inboundEmailId = "re_in_001";
    registerMockReceivedEmail(inboundEmailId, {
      from: `Dr. Sarah Jones <${seeded.email}>`,
      to: [`replies+${seeded.threadId}@reply.agency.com`],
      subject: "Re: Quick idea for Bright Smile Dental",
      text: "Yes, let's book a 15-minute call on Thursday!",
      html: "<p>Yes, let's book a 15-minute call on Thursday!</p>",
      messageId: "<reply-001@brightsmile.co.uk>",
      inReplyTo: `<${seeded.providerMessageId}@agency.com>`,
      references: `<${seeded.providerMessageId}@agency.com>`,
      receivedAt: "2026-12-28T11:15:00.000Z",
    });

    const payload = {
      type: "email.received",
      created_at: "2026-12-28T11:15:01.000Z",
      data: {
        email_id: inboundEmailId,
        from: seeded.email,
        to: [`replies+${seeded.threadId}@reply.agency.com`],
        subject: "Re: Quick idea for Bright Smile Dental",
      },
    };

    const firstRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_inbound_001",
      payload,
    });
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      ok: boolean;
      duplicate?: boolean;
      handled: string;
    };
    expect(firstJson.ok).toBe(true);
    expect(firstJson.duplicate).toBeUndefined();

    const db = createDb(env.DB);

    // Inbound message created with full fetched body & headers
    const threadMessages = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.workspaceId, "ws_a"),
          eq(messages.threadId, seeded.threadId),
        ),
      );
    expect(threadMessages).toHaveLength(2);
    const inboundMsg = threadMessages.find((m) => m.direction === "INBOUND");
    expect(inboundMsg).toBeDefined();
    expect(inboundMsg?.bodyText).toBe(
      "Yes, let's book a 15-minute call on Thursday!",
    );
    expect(inboundMsg?.bodyHtml).toContain("15-minute call");
    expect(inboundMsg?.inReplyTo).toBe(`<${seeded.providerMessageId}@agency.com>`);
    expect(inboundMsg?.messageIdHeader).toBe("<reply-001@brightsmile.co.uk>");
    expect(inboundMsg?.providerMessageId).toBe(inboundEmailId);

    // Thread marked unread & OPEN
    const [updatedThread] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, seeded.threadId));
    expect(updatedThread.unreadCount).toBe(1);
    expect(updatedThread.status).toBe("OPEN");

    // Prospect stage transitioned CONTACTED -> REPLIED
    const [updatedProspect] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, seeded.prospectId));
    expect(updatedProspect.stage).toBe("REPLIED");

    // Active enrollment halted -> STOPPED
    const [updatedEnrollment] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, seeded.enrollmentId));
    expect(updatedEnrollment.status).toBe("STOPPED");

    const eventsBeforeReplay = await db
      .select()
      .from(prospectEvents)
      .where(eq(prospectEvents.prospectId, seeded.prospectId));
    expect(eventsBeforeReplay.length).toBeGreaterThanOrEqual(2);

    // REVIEW FOCUS #1: Replay the exact same svix-id
    const replayRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_inbound_001",
      payload,
    });
    expect(replayRes.status).toBe(200);
    const replayJson = (await replayRes.json()) as {
      ok: boolean;
      duplicate?: boolean;
    };
    expect(replayJson).toMatchObject({ ok: true, duplicate: true });

    // Zero duplicate messages, threads, or prospect_events
    const messagesAfterReplay = await db
      .select()
      .from(messages)
      .where(eq(messages.threadId, seeded.threadId));
    expect(messagesAfterReplay).toHaveLength(2);

    const eventsAfterReplay = await db
      .select()
      .from(prospectEvents)
      .where(eq(prospectEvents.prospectId, seeded.prospectId));
    expect(eventsAfterReplay).toHaveLength(eventsBeforeReplay.length);

    const threadsAfterReplay = await db
      .select()
      .from(threads)
      .where(eq(threads.workspaceId, "ws_a"));
    expect(threadsAfterReplay).toHaveLength(1);
    expect(threadsAfterReplay[0].unreadCount).toBe(1);

    // Also replay same resend email_id with a different svix-id -> idempotent
    const secondDeliveryRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_inbound_001_retry",
      payload,
    });
    expect(secondDeliveryRes.status).toBe(200);
    expect(await secondDeliveryRes.json()).toMatchObject({
      ok: true,
      duplicate: true,
    });
    const messagesAfterSecondRetry = await db
      .select()
      .from(messages)
      .where(eq(messages.threadId, seeded.threadId));
    expect(messagesAfterSecondRetry).toHaveLength(2);
  });

  it("updates openedAt and clickedAt on email.opened and email.clicked webhooks", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A");
    const seeded = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
    });

    const openRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_open_1",
      payload: {
        type: "email.opened",
        created_at: "2026-12-28T10:30:00.000Z",
        data: { email_id: seeded.providerMessageId },
      },
    });
    expect(openRes.status).toBe(200);

    const clickRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_click_1",
      payload: {
        type: "email.clicked",
        created_at: "2026-12-28T10:35:00.000Z",
        data: {
          email_id: seeded.providerMessageId,
          click: { link: "https://agency.com/case-study" },
        },
      },
    });
    expect(clickRes.status).toBe(200);

    const db = createDb(env.DB);
    const [msg] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, seeded.messageId));
    expect(msg.openedAt).toBe("2026-12-28T10:30:00.000Z");
    expect(msg.clickedAt).toBe("2026-12-28T10:35:00.000Z");
    expect(msg.status).toBe("CLICKED");
  });

  it("handles email.bounced & email.complained by suppressing, halting enrollments, preserving stage, and surfacing Inbox bounce notice (with replay idempotency)", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A");
    const bouncedSeed = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
      prospectId: "pros_bounce",
      email: "bad@bounced-dental.test",
      threadId: "thr_bounce",
      providerMessageId: "re_bounce_001",
      stage: "CONTACTED",
    });

    const bouncePayload = {
      type: "email.bounced",
      created_at: "2026-12-28T10:45:00.000Z",
      data: {
        email_id: bouncedSeed.providerMessageId,
        to: [bouncedSeed.email],
        bounce: {
          message: "550 5.1.1 User unknown",
          type: "Permanent",
        },
      },
    };

    const bounceRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_bounce_1",
      payload: bouncePayload,
    });
    expect(bounceRes.status).toBe(200);

    const db = createDb(env.DB);
    const [bouncedProspect] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, bouncedSeed.prospectId));
    expect(bouncedProspect.contactability).toBe("BOUNCED");
    expect(bouncedProspect.contactQuality).toBe("BOUNCED");
    expect(bouncedProspect.stage).toBe("CONTACTED"); // Stage UNCHANGED!

    const [supRow] = await db
      .select()
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, "ws_a"),
          eq(suppressions.emailNormalized, bouncedSeed.email),
        ),
      );
    expect(supRow).toBeDefined();
    expect(supRow.reason).toBe("BOUNCED");

    const [stoppedEnr] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, bouncedSeed.enrollmentId));
    expect(stoppedEnr.status).toBe("STOPPED");

    const [bounceThread] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, bouncedSeed.threadId));
    expect(bounceThread.status).toBe("BOUNCED");
    expect(bounceThread.unreadCount).toBe(1);

    const bounceEventsBefore = await db
      .select()
      .from(prospectEvents)
      .where(eq(prospectEvents.prospectId, bouncedSeed.prospectId));

    // Replay same svix-id on email.bounced -> idempotent
    const bounceReplay = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_bounce_1",
      payload: bouncePayload,
    });
    expect(bounceReplay.status).toBe(200);
    expect(await bounceReplay.json()).toMatchObject({
      ok: true,
      duplicate: true,
    });

    const bounceEventsAfter = await db
      .select()
      .from(prospectEvents)
      .where(eq(prospectEvents.prospectId, bouncedSeed.prospectId));
    expect(bounceEventsAfter).toHaveLength(bounceEventsBefore.length);

    // Complaint test
    const complaintSeed = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
      prospectId: "pros_complaint",
      email: "angry@clinic.test",
      threadId: "thr_complaint",
      providerMessageId: "re_complaint_001",
      stage: "FOLLOW_UP",
    });

    const complaintRes = await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_complaint_1",
      payload: {
        type: "email.complained",
        created_at: "2026-12-28T10:50:00.000Z",
        data: {
          email_id: complaintSeed.providerMessageId,
          to: [complaintSeed.email],
        },
      },
    });
    expect(complaintRes.status).toBe(200);

    const [complainedProspect] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, complaintSeed.prospectId));
    expect(complainedProspect.contactability).toBe("DO_NOT_CONTACT");
    expect(complainedProspect.stage).toBe("FOLLOW_UP"); // Stage UNCHANGED!

    const [compSup] = await db
      .select()
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, "ws_a"),
          eq(suppressions.emailNormalized, complaintSeed.email),
        ),
      );
    expect(compSup?.reason).toBe("COMPLAINT");

    const [compEnr] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, complaintSeed.enrollmentId));
    expect(compEnr.status).toBe("STOPPED");

    const [compThread] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, complaintSeed.threadId));
    expect(compThread.status).toBe("BOUNCED");
    expect(compThread.unreadCount).toBe(1);
  });

  it("supports Shared Inbox listing/filters, markRead, per-seat reply with In-Reply-To threading, guardrails (409), seat assignment, and strict cross-workspace 404 isolation", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A", {
      sendingEnabled: true,
    });
    const wsB = await seedWorkspace("ws_b", "ws-b", "Agency B", {
      sendingEnabled: true,
      webhookSecret: WS_B_WEBHOOK_SECRET,
    });

    const seeded = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
      threadId: "thr_inbox_1",
    });

    // Deliver an inbound reply first
    registerMockReceivedEmail("re_in_inbox_1", {
      from: seeded.email,
      to: [`replies+${seeded.threadId}@reply.agency.com`],
      subject: "Re: Quick idea for Bright Smile Dental",
      text: "Sounds interesting, can you send pricing?",
      messageId: "<prospect-reply-1@brightsmile.co.uk>",
      inReplyTo: `<${seeded.providerMessageId}@agency.com>`,
      receivedAt: "2026-12-28T11:00:00.000Z",
    });
    await postSignedWebhook({
      workspaceId: "ws_a",
      secret: WS_A_WEBHOOK_SECRET,
      svixId: "svix_inbox_in_1",
      payload: {
        type: "email.received",
        data: { email_id: "re_in_inbox_1" },
      },
    });

    // List inbox with filters
    const listAll = await app.request(
      "/api/inbox?filter=all",
      { headers: { Cookie: wsA.admin.cookie } },
      makeTestEnv(),
    );
    expect(listAll.status).toBe(200);
    const listAllJson = (await listAll.json()) as {
      threads: Array<{
        id: string;
        unread: boolean;
        unreadCount: number;
        assignedUserId: string | null;
        assignedUserName: string | null;
        prospect: { businessName: string; stage: string } | null;
      }>;
      unreadThreadCount: number;
    };
    expect(listAllJson.threads).toHaveLength(1);
    expect(listAllJson.threads[0].unread).toBe(true);
    expect(listAllJson.threads[0].assignedUserName).toBe("Sam Owner");
    expect(listAllJson.threads[0].prospect?.businessName).toBe(
      "Bright Smile Dental",
    );
    expect(listAllJson.unreadThreadCount).toBe(1);

    // filter=mine for admin should be empty before reassignment
    const mineBefore = await app.request(
      "/api/inbox?filter=mine",
      { headers: { Cookie: wsA.admin.cookie } },
      makeTestEnv(),
    );
    expect(
      ((await mineBefore.json()) as { threads: unknown[] }).threads,
    ).toHaveLength(0);

    // Reassign thread to admin (active member of ws_a) -> 200
    const assignOk = await app.request(
      `/api/inbox/${seeded.threadId}/assign`,
      {
        method: "PATCH",
        headers: {
          Cookie: wsA.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ assignedUserId: wsA.admin.userId }),
      },
      makeTestEnv(),
    );
    expect(assignOk.status).toBe(200);
    const assignJson = (await assignOk.json()) as {
      thread: { assignedUserId: string; assignedUserName: string };
    };
    expect(assignJson.thread.assignedUserId).toBe(wsA.admin.userId);
    expect(assignJson.thread.assignedUserName).toBe("Alex Admin");

    // Reject assigning to non-member (user from ws_b) -> 400
    const assignBad = await app.request(
      `/api/inbox/${seeded.threadId}/assign`,
      {
        method: "PATCH",
        headers: {
          Cookie: wsA.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ assignedUserId: wsB.owner.userId }),
      },
      makeTestEnv(),
    );
    expect(assignBad.status).toBe(400);

    // filter=mine for admin now returns the reassigned thread
    const mineAfter = await app.request(
      "/api/inbox?filter=mine",
      { headers: { Cookie: wsA.admin.cookie } },
      makeTestEnv(),
    );
    expect(
      ((await mineAfter.json()) as { threads: unknown[] }).threads,
    ).toHaveLength(1);

    // GET /api/inbox/:threadId?markRead=true clears unread
    const detailRes = await app.request(
      `/api/inbox/${seeded.threadId}?markRead=true`,
      { headers: { Cookie: wsA.admin.cookie } },
      makeTestEnv(),
    );
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      thread: { unread: boolean; unreadCount: number };
      messages: Array<{ direction: string; bodyText: string }>;
      prospect: { id: string; stage: string };
    };
    expect(detailJson.thread.unread).toBe(false);
    expect(detailJson.thread.unreadCount).toBe(0);
    expect(detailJson.messages).toHaveLength(2);
    expect(detailJson.prospect.stage).toBe("REPLIED");

    // PATCH /api/inbox/:threadId toggles unread and status
    const patchRes = await app.request(
      `/api/inbox/${seeded.threadId}`,
      {
        method: "PATCH",
        headers: {
          Cookie: wsA.admin.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ unread: true, status: "OPEN" }),
      },
      makeTestEnv(),
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      thread: { unread: boolean; status: string };
    };
    expect(patchJson.thread.unread).toBe(true);
    expect(patchJson.thread.status).toBe("OPEN");

    // Reply as Alex (admin seat) -> sends via mock Resend from Alex <alex@agency.com> with In-Reply-To
    const replyRes = await app.request(
      `/api/inbox/${seeded.threadId}/reply`,
      {
        method: "POST",
        headers: {
          Cookie: wsA.admin.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          body: "Happy to share pricing — here is our starter retainer breakdown.",
        }),
      },
      makeTestEnv(),
    );
    expect(replyRes.status).toBe(201);
    const replyJson = (await replyRes.json()) as {
      message: {
        direction: string;
        fromEmail: string;
        inReplyTo: string;
        sentByUserId: string;
      };
      thread: { unread: boolean; status: string };
    };
    expect(replyJson.message.direction).toBe("OUTBOUND");
    expect(replyJson.message.fromEmail).toBe("alex@agency.com");
    expect(replyJson.message.inReplyTo).toBe("<prospect-reply-1@brightsmile.co.uk>");
    expect(replyJson.message.sentByUserId).toBe(wsA.admin.userId);
    expect(replyJson.thread.unread).toBe(false);
    expect(replyJson.thread.status).toBe("WAITING");

    const sentEmails = getMockSentEmails();
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].from).toBe("Alex <alex@agency.com>");
    expect(sentEmails[0].replyTo).toBe(`replies+${seeded.threadId}@reply.agency.com`);
    expect(sentEmails[0].headers["In-Reply-To"]).toBe(
      "<prospect-reply-1@brightsmile.co.uk>",
    );
    expect(sentEmails[0].headers.References).toContain(
      `<${seeded.providerMessageId}@agency.com>`,
    );
    expect(sentEmails[0].headers.References).toContain(
      "<prospect-reply-1@brightsmile.co.uk>",
    );

    // Reply fails with 409 when sendingEnabled = false
    const db = createDb(env.DB);
    await db
      .update(workspaces)
      .set({ sendingEnabled: false })
      .where(eq(workspaces.id, "ws_a"));

    const disabledReplyRes = await app.request(
      `/api/inbox/${seeded.threadId}/reply`,
      {
        method: "POST",
        headers: {
          Cookie: wsA.admin.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: "Should be blocked by kill switch" }),
      },
      makeTestEnv(),
    );
    expect(disabledReplyRes.status).toBe(409);

    // Re-enable sending, then mark prospect BOUNCED -> reply fails with 409
    await db
      .update(workspaces)
      .set({ sendingEnabled: true })
      .where(eq(workspaces.id, "ws_a"));
    await db
      .update(prospects)
      .set({ contactability: "BOUNCED" })
      .where(eq(prospects.id, seeded.prospectId));

    const bouncedReplyRes = await app.request(
      `/api/inbox/${seeded.threadId}/reply`,
      {
        method: "POST",
        headers: {
          Cookie: wsA.admin.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: "Should be blocked by BOUNCED" }),
      },
      makeTestEnv(),
    );
    expect(bouncedReplyRes.status).toBe(409);

    // Reset contactability to OK, add suppression -> reply fails with 409
    await db
      .update(prospects)
      .set({ contactability: "OK" })
      .where(eq(prospects.id, seeded.prospectId));
    await db.insert(suppressions).values({
      id: "sup_manual_1",
      workspaceId: "ws_a",
      email: seeded.email,
      emailNormalized: seeded.email.toLowerCase(),
      reason: "MANUAL",
    });

    const suppressedReplyRes = await app.request(
      `/api/inbox/${seeded.threadId}/reply`,
      {
        method: "POST",
        headers: {
          Cookie: wsA.admin.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: "Should be blocked by suppression" }),
      },
      makeTestEnv(),
    );
    expect(suppressedReplyRes.status).toBe(409);

    // Strict cross-workspace isolation: ws_b gets 404 on every inbox thread route
    const crossGet = await app.request(
      `/api/inbox/${seeded.threadId}`,
      { headers: { Cookie: wsB.owner.cookie } },
      makeTestEnv(),
    );
    expect(crossGet.status).toBe(404);

    const crossReply = await app.request(
      `/api/inbox/${seeded.threadId}/reply`,
      {
        method: "POST",
        headers: {
          Cookie: wsB.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ body: "Cross workspace attempt" }),
      },
      makeTestEnv(),
    );
    expect(crossReply.status).toBe(404);

    const crossAssign = await app.request(
      `/api/inbox/${seeded.threadId}/assign`,
      {
        method: "PATCH",
        headers: {
          Cookie: wsB.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ assignedUserId: wsB.owner.userId }),
      },
      makeTestEnv(),
    );
    expect(crossAssign.status).toBe(404);

    const crossPatch = await app.request(
      `/api/inbox/${seeded.threadId}`,
      {
        method: "PATCH",
        headers: {
          Cookie: wsB.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "CLOSED" }),
      },
      makeTestEnv(),
    );
    expect(crossPatch.status).toBe(404);
  });

  it("gates POST /api/dev/simulate-webhook behind MOCK_PROVIDERS=true and session auth", async () => {
    const wsA = await seedWorkspace("ws_a", "ws-a", "Agency A");
    const seeded = await seedContactedProspectWithThread({
      workspaceId: "ws_a",
      ownerUserId: wsA.owner.userId,
      threadId: "thr_sim_1",
    });

    // Disabled when MOCK_PROVIDERS !== "true" -> 404
    const disabledRes = await app.request(
      "/api/dev/simulate-webhook",
      {
        method: "POST",
        headers: {
          Cookie: wsA.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          type: "email.received",
          threadId: seeded.threadId,
          text: "Simulated reply",
        }),
      },
      makeTestEnv({ MOCK_PROVIDERS: "false" }),
    );
    expect(disabledRes.status).toBe(404);

    // Requires session when MOCK_PROVIDERS === "true" -> 401
    const unauthRes = await app.request(
      "/api/dev/simulate-webhook",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "email.received",
          threadId: seeded.threadId,
          text: "Simulated reply",
        }),
      },
      makeTestEnv({ MOCK_PROVIDERS: "true" }),
    );
    expect(unauthRes.status).toBe(401);

    // Works when authenticated + MOCK_PROVIDERS === "true"
    const simRes = await app.request(
      "/api/dev/simulate-webhook",
      {
        method: "POST",
        headers: {
          Cookie: wsA.owner.cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          type: "email.received",
          threadId: seeded.threadId,
          text: "Simulated prospect reply!",
          svixId: "svix_sim_001",
        }),
      },
      makeTestEnv({ MOCK_PROVIDERS: "true" }),
    );
    expect(simRes.status).toBe(200);
    expect(await simRes.json()).toMatchObject({
      ok: true,
      handled: "email.received",
    });

    const db = createDb(env.DB);
    const [prospect] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, seeded.prospectId));
    expect(prospect.stage).toBe("REPLIED");

    const [eventRow] = await db
      .select()
      .from(webhookEvents)
      .where(eq(webhookEvents.providerEventId, "svix_sim_001"));
    expect(eventRow?.status).toBe("PROCESSED");
  });
});
