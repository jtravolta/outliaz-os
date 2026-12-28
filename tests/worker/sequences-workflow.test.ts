import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  businessTypes,
  enrollments,
  messages,
  offers,
  prospects,
  sequences,
  suppressions,
  threads,
  users,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { seedWorkspaceTaxonomy } from "../../src/db/seed";
import {
  clearMockSentEmails,
  fetchReceivedResendEmail,
  getMockSentEmails,
  registerMockReceivedEmail,
  renderEmailTemplate,
  resolveTrackingSecret,
  signUnsubscribeToken,
  verifyUnsubscribeToken,
} from "../../src/server/email/resend";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";
import { createSessionForUser } from "../../src/server/middleware/session";
import {
  computeNextEligibleSendTime,
  executeSequenceStepSend,
} from "../../src/server/workflows/sequence";

const TEST_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
const TEST_TRACKING_SECRET = "test-tracking-secret-for-unsubscribe-hmac";

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    APP_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    TRACKING_SECRET: TEST_TRACKING_SECRET,
    MOCK_PROVIDERS: "true",
    // Prevent real background workflow execution from racing with D1 resets in tests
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

async function seedWorkspaceWithActors(
  wsId: string,
  slug: string,
  name: string,
  opts?: {
    sendingEnabled?: boolean;
    dailySendCap?: number;
    hourlySendCap?: number;
    domain?: string | null;
    inboundDomain?: string | null;
    domainVerifiedAt?: string | null;
    timezone?: string;
    sendWindowStart?: string;
    sendWindowEnd?: string;
  },
): Promise<{
  owner: TestActor;
  admin: TestActor;
  member: TestActor;
  dentistBusinessTypeId: string;
}> {
  const db = createDb(env.DB);

  await db.insert(workspaces).values({
    id: wsId,
    name,
    slug,
    sendingEnabled: opts?.sendingEnabled ?? false,
    dailySendCap: opts?.dailySendCap ?? 50,
    hourlySendCap: opts?.hourlySendCap ?? 15,
    domain: opts?.domain !== undefined ? opts.domain : "agency.com",
    inboundDomain: opts?.inboundDomain ?? null,
    domainVerifiedAt:
      opts?.domainVerifiedAt !== undefined
        ? opts.domainVerifiedAt
        : "2026-12-01T00:00:00.000Z",
    timezone: opts?.timezone ?? "UTC",
    sendWindowStart: opts?.sendWindowStart ?? "08:30",
    sendWindowEnd: opts?.sendWindowEnd ?? "17:30",
  });

  await seedWorkspaceTaxonomy(db, wsId);

  const ownerId = `usr_${wsId}_owner`;
  const adminId = `usr_${wsId}_admin`;
  const memberId = `usr_${wsId}_member`;

  await db.insert(users).values([
    {
      id: ownerId,
      name: "Sam",
      email: `owner@${slug}.test`,
      emailVerified: true,
    },
    {
      id: adminId,
      name: "Alex",
      email: `admin@${slug}.test`,
      emailVerified: true,
    },
    {
      id: memberId,
      name: "Jordan",
      email: `member@${slug}.test`,
      emailVerified: true,
    },
  ]);

  await db.insert(workspaceMembers).values([
    {
      id: `wm_${wsId}_owner`,
      workspaceId: wsId,
      userId: ownerId,
      role: "OWNER",
      senderName: "Sam",
      senderEmail: "sam@agency.com",
      status: "ACTIVE",
    },
    {
      id: `wm_${wsId}_admin`,
      workspaceId: wsId,
      userId: adminId,
      role: "ADMIN",
      senderName: "Alex",
      senderEmail: "alex@agency.com",
      status: "ACTIVE",
    },
    {
      id: `wm_${wsId}_member`,
      workspaceId: wsId,
      userId: memberId,
      role: "MEMBER",
      senderName: "Jordan",
      senderEmail: "jordan@agency.com",
      status: "ACTIVE",
    },
  ]);

  const ownerSes = await createSessionForUser(db, ownerId, wsId);
  const adminSes = await createSessionForUser(db, adminId, wsId);
  const memberSes = await createSessionForUser(db, memberId, wsId);

  const [dentist] = await db
    .select()
    .from(businessTypes)
    .where(
      and(
        eq(businessTypes.workspaceId, wsId),
        eq(businessTypes.industrySlug, "HEALTHCARE"),
        eq(businessTypes.slug, "dentist"),
      ),
    );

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
    dentistBusinessTypeId: dentist.id,
  };
}

async function seedQualifiedProspect(
  wsId: string,
  dentistBusinessTypeId: string,
  overrides?: Partial<typeof prospects.$inferInsert>,
) {
  const db = createDb(env.DB);
  const id = overrides?.id ?? `prs_${crypto.randomUUID().slice(0, 12)}`;
  const email = overrides?.contactEmail ?? "dr.jane@brightsmile.co.uk";
  await db.insert(prospects).values({
    id,
    workspaceId: wsId,
    businessName: "Bright Smile Dental",
    website: "https://brightsmile.co.uk",
    domainNormalized: "brightsmile.co.uk",
    industrySlug: "HEALTHCARE",
    businessTypeId: dentistBusinessTypeId,
    companySize: "SMALL",
    countryCode: "GB",
    fit: "STRONG",
    priority: "HIGH",
    stage: "QUALIFIED",
    contactability: "OK",
    contactName: "Jane Doe",
    contactEmail: email,
    contactEmailNormalized: email ? email.trim().toLowerCase() : null,
    contactRole: "OWNER",
    contactQuality: "VERIFIED",
    ...overrides,
  });
  return id;
}

function apiFetch(
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  },
  testEnv: Env,
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }

  const body =
    opts.body === undefined
      ? undefined
      : typeof opts.body === "string"
        ? opts.body
        : JSON.stringify(opts.body);

  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: opts.method ?? "GET",
      headers,
      body,
    }),
    testEnv,
  );
}

describe("Task 7: Offers, Sequences, Resend Delivery & SequenceWorkflow", () => {
  beforeEach(async () => {
    await resetTables();
  });

  it("supports Offer CRUD, enforces cross-workspace 404, and rejects deleting an offer linked to an active sequence (409)", async () => {
    const testEnv = makeTestEnv();
    const wsA = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");
    const wsB = await seedWorkspaceWithActors("ws_b", "beta", "Beta Agency");

    // Create offer in wsA
    const createRes = await apiFetch(
      "/api/offers",
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: {
          name: "Website Conversion Sprint",
          summary: "High-converting dark redesign in 14 days",
          targetIndustries: ["HEALTHCARE"],
          targetServices: ["WEBSITE_REDESIGN"],
          valueProp: "Double booked consultations in 60 days",
          ctaText: "Worth a quick 10-minute walkthrough?",
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      offer: {
        id: string;
        name: string;
        targetIndustries: string[];
        targetServices: string[];
      };
    };
    expect(created.offer.name).toBe("Website Conversion Sprint");
    expect(created.offer.targetIndustries).toEqual(["HEALTHCARE"]);
    expect(created.offer.targetServices).toEqual(["WEBSITE_REDESIGN"]);

    // List offers in wsA and wsB
    const listARes = await apiFetch(
      "/api/offers",
      { cookie: wsA.member.cookie },
      testEnv,
    );
    expect(listARes.status).toBe(200);
    const listA = (await listARes.json()) as { offers: Array<{ id: string }> };
    expect(listA.offers.map((o) => o.id)).toEqual([created.offer.id]);

    const listBRes = await apiFetch(
      "/api/offers",
      { cookie: wsB.owner.cookie },
      testEnv,
    );
    expect(listBRes.status).toBe(200);
    const listB = (await listBRes.json()) as { offers: Array<{ id: string }> };
    expect(listB.offers).toHaveLength(0);

    // Update offer in wsA
    const patchRes = await apiFetch(
      `/api/offers/${created.offer.id}`,
      {
        method: "PATCH",
        cookie: wsA.owner.cookie,
        body: { name: "Dental Conversion Sprint" },
      },
      testEnv,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { offer: { name: string } };
    expect(patched.offer.name).toBe("Dental Conversion Sprint");

    // Cross-workspace GET/PATCH/DELETE must return 404
    const crossGet = await apiFetch(
      `/api/offers/${created.offer.id}`,
      { cookie: wsB.owner.cookie },
      testEnv,
    );
    expect(crossGet.status).toBe(404);

    const crossPatch = await apiFetch(
      `/api/offers/${created.offer.id}`,
      {
        method: "PATCH",
        cookie: wsB.owner.cookie,
        body: { name: "Hijacked" },
      },
      testEnv,
    );
    expect(crossPatch.status).toBe(404);

    const crossDel = await apiFetch(
      `/api/offers/${created.offer.id}`,
      { method: "DELETE", cookie: wsB.owner.cookie },
      testEnv,
    );
    expect(crossDel.status).toBe(404);

    // Create sequence linked to offer, add step, activate sequence
    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: {
          name: "Dental Q1 Outbound",
          offerId: created.offer.id,
        },
      },
      testEnv,
    );
    expect(seqRes.status).toBe(201);
    const { sequence } = (await seqRes.json()) as {
      sequence: { id: string };
    };

    const stepRes = await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Quick idea for {{businessName}}",
          bodyTemplate: "Hi {{firstName}}, saw {{businessName}}.",
        },
      },
      testEnv,
    );
    expect(stepRes.status).toBe(201);

    const actRes = await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(actRes.status).toBe(200);

    // Deleting an offer linked to an active sequence must fail with 409
    const delBlockedRes = await apiFetch(
      `/api/offers/${created.offer.id}`,
      { method: "DELETE", cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(delBlockedRes.status).toBe(409);

    // Pause sequence -> deleting offer now succeeds
    const pauseRes = await apiFetch(
      `/api/sequences/${sequence.id}/pause`,
      { method: "POST", cookie: wsA.admin.cookie },
      testEnv,
    );
    expect(pauseRes.status).toBe(200);

    const delOkRes = await apiFetch(
      `/api/offers/${created.offer.id}`,
      { method: "DELETE", cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(delOkRes.status).toBe(200);

    const getAfterDel = await apiFetch(
      `/api/offers/${created.offer.id}`,
      { cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(getAfterDel.status).toBe(404);
  });

  it("enforces RBAC on sequence activation, requires >= 1 step, enforces enrollment gate (422), and allows qualified enrollment (201)", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // Create sequence
    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.member.cookie,
        body: { name: "Outbound Sequence 1" },
      },
      testEnv,
    );
    expect(seqRes.status).toBe(201);
    const { sequence } = (await seqRes.json()) as {
      sequence: { id: string; status: string };
    };
    expect(sequence.status).toBe("DRAFT");

    // Activation with 0 steps by OWNER -> 400
    const actEmpty = await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );
    expect(actEmpty.status).toBe(400);

    // Add step 1
    const stepRes = await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.member.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hello {{firstName}}",
          bodyTemplate: "Reaching out about {{businessName}}.",
        },
      },
      testEnv,
    );
    expect(stepRes.status).toBe(201);

    // Activation by MEMBER -> 403
    const actMember = await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.member.cookie },
      testEnv,
    );
    expect(actMember.status).toBe(403);

    // Activation by ADMIN -> 200
    const actAdmin = await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.admin.cookie },
      testEnv,
    );
    expect(actAdmin.status).toBe(200);
    const actBody = (await actAdmin.json()) as {
      sequence: { status: string };
    };
    expect(actBody.sequence.status).toBe("ACTIVE");

    // Unqualified prospect (stage NEW) fails enrollment gate -> 422
    const unqualifiedId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      {
        id: "prs_new_only",
        stage: "NEW",
        contactEmail: "new@clinic.co.uk",
      },
    );

    const enrollFailRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: unqualifiedId },
      },
      testEnv,
    );
    expect(enrollFailRes.status).toBe(422);
    const failBody = (await enrollFailRes.json()) as { missing: string[] };
    expect(failBody.missing.length).toBeGreaterThan(0);

    // Qualified prospect succeeds -> 201 ACTIVE enrollment
    const qualifiedId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      { id: "prs_qual_1" },
    );

    const enrollOkRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: qualifiedId },
      },
      testEnv,
    );
    expect(enrollOkRes.status).toBe(201);
    const enrolled = (await enrollOkRes.json()) as {
      enrollment: {
        id: string;
        status: string;
        prospectId: string;
        sequenceId: string;
        currentStepOrder: number;
      };
    };
    expect(enrolled.enrollment.status).toBe("ACTIVE");
    expect(enrolled.enrollment.prospectId).toBe(qualifiedId);
    expect(enrolled.enrollment.currentStepOrder).toBe(1);

    // Re-enrolling same prospect while ACTIVE fails gate -> 422
    const enrollDupRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: qualifiedId },
      },
      testEnv,
    );
    expect(enrollDupRes.status).toBe(422);

    // Pause, resume, and stop enrollment controls
    const pauseEnrRes = await apiFetch(
      `/api/enrollments/${enrolled.enrollment.id}/pause`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );
    expect(pauseEnrRes.status).toBe(200);
    expect(
      ((await pauseEnrRes.json()) as { enrollment: { status: string } })
        .enrollment.status,
    ).toBe("PAUSED");

    const resumeEnrRes = await apiFetch(
      `/api/enrollments/${enrolled.enrollment.id}/resume`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );
    expect(resumeEnrRes.status).toBe(200);
    expect(
      ((await resumeEnrRes.json()) as { enrollment: { status: string } })
        .enrollment.status,
    ).toBe("ACTIVE");

    const stopEnrRes = await apiFetch(
      `/api/enrollments/${enrolled.enrollment.id}/stop`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { reason: "Booked via phone" },
      },
      testEnv,
    );
    expect(stopEnrRes.status).toBe(200);
    expect(
      ((await stopEnrRes.json()) as { enrollment: { status: string } })
        .enrollment.status,
    ).toBe("STOPPED");
  });

  it("defers delivery with 0 Resend calls when workspaces.sending_enabled is false", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: false,
    });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Safe Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hi {{firstName}}",
          bodyTemplate: "Hello from {{senderName}}",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const prospectId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
    );
    const enrollRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId },
      },
      testEnv,
    );
    const { enrollment } = (await enrollRes.json()) as {
      enrollment: { id: string };
    };

    // Monday 10:00 UTC (inside business hours), but sending_enabled = false
    const now = new Date("2026-12-28T10:00:00.000Z");
    const result = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrollment.id,
      stepPosition: 1,
      now,
    });

    expect(result.outcome).toBe("deferred");
    expect(result.nextRunAt).toBeInstanceOf(Date);
    expect(result.nextRunAt!.getTime()).toBeGreaterThan(now.getTime());
    expect(getMockSentEmails()).toHaveLength(0);
  });

  it("defers delivery with 0 Resend calls when workspace-wide daily ramp cap across seats is reached", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    // Domain verified 1 day before `now` -> ramp cap = min(50, 5 * 1) = 5
    const now = new Date("2026-12-28T10:30:00.000Z");
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
      dailySendCap: 50,
      hourlySendCap: 20,
      domainVerifiedAt: "2026-12-27T08:00:00.000Z",
    });

    // Seed a thread and 5 already-sent outbound messages across multiple seats today
    await db.insert(threads).values({
      id: "thr_cap_seed",
      workspaceId: "ws_a",
      subject: "Seed",
      status: "OPEN",
    });
    for (let i = 0; i < 5; i++) {
      await db.insert(messages).values({
        id: `msg_cap_${i}`,
        workspaceId: "ws_a",
        threadId: "thr_cap_seed",
        direction: "OUTBOUND",
        fromEmail: i % 2 === 0 ? "sam@agency.com" : "alex@agency.com",
        toEmail: `lead${i}@example.com`,
        subject: "Seeded",
        bodyText: "Seeded",
        status: "SENT",
        sentAt: `2026-12-28T09:0${i}:00.000Z`,
      });
    }

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Ramp Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hi {{firstName}}",
          bodyTemplate: "Test body",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const prospectId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
    );
    const enrollRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId },
      },
      testEnv,
    );
    const { enrollment } = (await enrollRes.json()) as {
      enrollment: { id: string };
    };

    const result = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrollment.id,
      stepPosition: 1,
      now,
    });

    expect(result.outcome).toBe("deferred");
    expect(result.nextRunAt).toBeInstanceOf(Date);
    // Next business day (Tuesday Dec 29, 08:30 UTC)
    expect(result.nextRunAt!.toISOString()).toBe("2026-12-29T08:30:00.000Z");
    expect(getMockSentEmails()).toHaveLength(0);
  });

  it("aborts delivery with 0 Resend calls when prospect becomes REPLIED, DISQUALIFIED, suppressed, or enrollment PAUSED before wake-up (Review Focus #5)", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
    });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Race Guard Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hi",
          bodyTemplate: "Body",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const now = new Date("2026-12-28T11:00:00.000Z");

    // Case 1: Prospect transitions to REPLIED
    const pReplied = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      { id: "prs_replied", contactEmail: "replied@clinic.test" },
    );
    const enr1Res = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: pReplied },
      },
      testEnv,
    );
    const enr1 = ((await enr1Res.json()) as { enrollment: { id: string } })
      .enrollment;
    await db
      .update(prospects)
      .set({ stage: "REPLIED" })
      .where(eq(prospects.id, pReplied));

    const res1 = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enr1.id,
      stepPosition: 1,
      now,
    });
    expect(res1.outcome).toBe("stopped");
    const [enr1Row] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enr1.id));
    expect(enr1Row.status).toBe("STOPPED");

    // Case 2: Prospect transitions to DISQUALIFIED
    const pDisq = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      { id: "prs_disq", contactEmail: "disq@clinic.test" },
    );
    const enr2Res = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: pDisq },
      },
      testEnv,
    );
    const enr2 = ((await enr2Res.json()) as { enrollment: { id: string } })
      .enrollment;
    await db
      .update(prospects)
      .set({ stage: "DISQUALIFIED", priority: "DISQUALIFIED" })
      .where(eq(prospects.id, pDisq));

    const res2 = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enr2.id,
      stepPosition: 1,
      now,
    });
    expect(res2.outcome).toBe("stopped");
    const [enr2Row] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enr2.id));
    expect(enr2Row.status).toBe("STOPPED");

    // Case 3: Enrollment paused before wake-up keeps PAUSED status
    const pPaused = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      { id: "prs_paused", contactEmail: "paused@clinic.test" },
    );
    const enr3Res = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: pPaused },
      },
      testEnv,
    );
    const enr3 = ((await enr3Res.json()) as { enrollment: { id: string } })
      .enrollment;
    await apiFetch(
      `/api/enrollments/${enr3.id}/pause`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const res3 = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enr3.id,
      stepPosition: 1,
      now,
    });
    expect(res3.outcome).toBe("stopped");
    const [enr3Row] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enr3.id));
    expect(enr3Row.status).toBe("PAUSED");

    expect(getMockSentEmails()).toHaveLength(0);
  });

  it("executes 2-step sequence happy path with per-seat From, Reply-To, RFC 8058 headers, text+html, stage promotion, and completion", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
      domain: "agency.com",
      inboundDomain: null, // tests fallback reply.<domain>
    });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "2-Step Dental Outreach" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };

    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Quick question for {{businessName}}",
          bodyTemplate:
            "Hi {{firstName}},\n\nLoved seeing {{businessName}}'s work.",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 2,
          delayDays: 2,
          subjectTemplate: "Re: Quick question for {{businessName}}",
          bodyTemplate: "Hi {{firstName}}, bumping this up.\n\nBest,\n{{senderName}}",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const prospectId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      { id: "prs_happy" },
    );

    const enrollRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId },
      },
      testEnv,
    );
    const { enrollment } = (await enrollRes.json()) as {
      enrollment: { id: string };
    };

    // Step 1 on Monday Dec 28, 2026 at 10:00 UTC
    const step1Now = new Date("2026-12-28T10:00:00.000Z");
    const step1Res = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrollment.id,
      stepPosition: 1,
      now: step1Now,
      appOrigin: "https://app.outliaz.test",
    });

    expect(step1Res.outcome).toBe("sent");
    expect(step1Res.threadId).toBeTruthy();
    expect(step1Res.messageId).toBeTruthy();
    expect(step1Res.nextRunAt?.toISOString()).toBe("2026-12-30T10:00:00.000Z");

    const sentAfter1 = getMockSentEmails();
    expect(sentAfter1).toHaveLength(1);
    const mail1 = sentAfter1[0];
    expect(mail1.from).toBe("Sam <sam@agency.com>");
    expect(mail1.replyTo).toBe(`replies+${step1Res.threadId}@reply.agency.com`);
    expect(mail1.to).toBe("dr.jane@brightsmile.co.uk");
    expect(mail1.subject).toBe("Quick question for Bright Smile Dental");
    expect(mail1.text).toContain("Hi Jane,");
    expect(mail1.html).toContain("Bright Smile Dental");
    expect(mail1.headers["List-Unsubscribe"]).toMatch(
      /^<https:\/\/app\.outliaz\.test\/u\/[^>]+>$/,
    );
    expect(mail1.headers["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );

    // Prospect promoted QUALIFIED -> CONTACTED
    const [pAfter1] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, prospectId));
    expect(pAfter1.stage).toBe("CONTACTED");

    // Thread and message rows persisted
    const [thrRow] = await db
      .select()
      .from(threads)
      .where(eq(threads.id, step1Res.threadId!));
    expect(thrRow).toBeTruthy();
    expect(thrRow.prospectId).toBe(prospectId);
    expect(thrRow.enrollmentId).toBe(enrollment.id);

    const msgRowsAfter1 = await db
      .select()
      .from(messages)
      .where(eq(messages.threadId, step1Res.threadId!));
    expect(msgRowsAfter1).toHaveLength(1);
    expect(msgRowsAfter1[0].status).toBe("SENT");
    expect(msgRowsAfter1[0].providerMessageId).toBe(mail1.providerMessageId);

    // Step 2 on Wednesday Dec 30, 2026 at 10:00 UTC
    const step2Now = new Date("2026-12-30T10:00:00.000Z");
    const step2Res = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrollment.id,
      stepPosition: 2,
      now: step2Now,
      appOrigin: "https://app.outliaz.test",
    });

    expect(step2Res.outcome).toBe("completed");
    expect(step2Res.threadId).toBe(step1Res.threadId);

    const sentAfter2 = getMockSentEmails();
    expect(sentAfter2).toHaveLength(2);
    const mail2 = sentAfter2[1];
    expect(mail2.headers["In-Reply-To"]).toBe(mail1.messageIdHeader);
    expect(mail2.headers["References"]).toBe(mail1.messageIdHeader);

    // Prospect promoted CONTACTED -> FOLLOW_UP
    const [pAfter2] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, prospectId));
    expect(pAfter2.stage).toBe("FOLLOW_UP");

    // Enrollment marked COMPLETED
    const [enrAfter2] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enrollment.id));
    expect(enrAfter2.status).toBe("COMPLETED");
    expect(enrAfter2.completedAt).toBeTruthy();
  });

  it("handles signed RFC 8058 unsubscribe (GET confirmation + POST one-click) without changing prospect.stage, and rejects tampered tokens (400)", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
    });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Unsub Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hi",
          bodyTemplate: "Body",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const prospectId = await seedQualifiedProspect(
      "ws_a",
      ws.dentistBusinessTypeId,
      {
        id: "prs_unsub",
        stage: "CONTACTED",
        contactEmail: "owner@dentalcare.co.uk",
      },
    );

    const enrollRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId },
      },
      testEnv,
    );
    const { enrollment } = (await enrollRes.json()) as {
      enrollment: { id: string };
    };

    const token = await signUnsubscribeToken(
      {
        workspaceId: "ws_a",
        prospectId,
        email: "owner@dentalcare.co.uk",
      },
      TEST_TRACKING_SECRET,
    );

    // Verify token round-trip
    const verified = await verifyUnsubscribeToken(token, TEST_TRACKING_SECRET);
    expect(verified).toEqual({
      workspaceId: "ws_a",
      prospectId,
      email: "owner@dentalcare.co.uk",
    });

    // GET confirmation page does not unsubscribe yet
    const getRes = await apiFetch(`/u/${token}`, { method: "GET" }, testEnv);
    expect(getRes.status).toBe(200);
    const html = await getRes.text();
    expect(html).toContain("#08090B");
    expect(html).toContain('method="POST"');

    // Tampered token returns 400 on GET and POST
    const tampered = `${token.slice(0, -4)}XXXX`;
    const tamperedGet = await apiFetch(`/u/${tampered}`, {}, testEnv);
    expect(tamperedGet.status).toBe(400);
    const tamperedPost = await apiFetch(
      `/u/${tampered}`,
      { method: "POST" },
      testEnv,
    );
    expect(tamperedPost.status).toBe(400);

    // Valid POST one-click unsubscribes, adds suppression, stops enrollment, leaves stage unchanged
    const postRes = await apiFetch(
      `/u/${token}`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      },
      testEnv,
    );
    expect(postRes.status).toBe(200);

    const [pRow] = await db
      .select()
      .from(prospects)
      .where(eq(prospects.id, prospectId));
    expect(pRow.contactability).toBe("UNSUBSCRIBED");
    expect(pRow.stage).toBe("CONTACTED"); // unchanged!

    const [supRow] = await db
      .select()
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, "ws_a"),
          eq(suppressions.emailNormalized, "owner@dentalcare.co.uk"),
        ),
      );
    expect(supRow).toBeTruthy();
    expect(supRow.reason).toBe("UNSUBSCRIBED");

    const [enrRow] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enrollment.id));
    expect(enrRow.status).toBe("STOPPED");
  });

  it("supports business-window scheduling across weekends, template rendering, and mock Resend Receiving API", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);

    // Saturday morning -> jumps to Monday 08:30 UTC
    const sat = new Date("2026-12-26T10:00:00.000Z");
    const mon = computeNextEligibleSendTime({
      now: sat,
      timezone: "UTC",
      sendWindowStart: "08:30",
      sendWindowEnd: "17:30",
    });
    expect(mon.toISOString()).toBe("2026-12-28T08:30:00.000Z");

    // Friday + 1 business day -> Monday same time
    const fri = new Date("2026-12-25T11:15:00.000Z");
    const nextBiz = computeNextEligibleSendTime({
      now: fri,
      timezone: "UTC",
      sendWindowStart: "08:30",
      sendWindowEnd: "17:30",
      addBusinessDays: 1,
    });
    expect(nextBiz.toISOString()).toBe("2026-12-28T11:15:00.000Z");

    expect(
      renderEmailTemplate("Hi {{ firstName }} at {{businessName}}!", {
        firstName: "Jane",
        businessName: "Bright Smile",
      }),
    ).toBe("Hi Jane at Bright Smile!");

    registerMockReceivedEmail("rcv_001", {
      from: "dr.jane@brightsmile.co.uk",
      to: ["replies+thr_123@reply.agency.com"],
      subject: "Re: Quick question",
      text: "Yes, let's chat Thursday!",
      inReplyTo: "<re_mock_000001@agency.com>",
    });
    const received = await fetchReceivedResendEmail(
      testEnv,
      db,
      "ws_a",
      "rcv_001",
    );
    expect(received.id).toBe("rcv_001");
    expect(received.text).toBe("Yes, let's chat Thursday!");
    expect(received.inReplyTo).toBe("<re_mock_000001@agency.com>");
  });

  it("defers outside business hours and on hourly cap, enforces suppression race guard, respects custom inboundDomain, and is idempotent on step retry", async () => {
    const testEnv = makeTestEnv();
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
      dailySendCap: 50,
      hourlySendCap: 1,
      domain: "agency.com",
      inboundDomain: "in.agency.com",
    });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Guardrail Edge Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Hello {{firstName}}",
          bodyTemplate: "Checking in on {{businessName}}",
        },
      },
      testEnv,
    );
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      testEnv,
    );

    const p1 = await seedQualifiedProspect("ws_a", ws.dentistBusinessTypeId, {
      id: "prs_edge_1",
      contactEmail: "p1@dental.test",
    });
    const p2 = await seedQualifiedProspect("ws_a", ws.dentistBusinessTypeId, {
      id: "prs_edge_2",
      contactEmail: "p2@dental.test",
    });
    const pSup = await seedQualifiedProspect("ws_a", ws.dentistBusinessTypeId, {
      id: "prs_edge_sup",
      contactEmail: "sup@dental.test",
    });

    const e1 = (
      (await (
        await apiFetch(
          `/api/sequences/${sequence.id}/enroll`,
          { method: "POST", cookie: ws.owner.cookie, body: { prospectId: p1 } },
          testEnv,
        )
      ).json()) as { enrollment: { id: string } }
    ).enrollment;
    const e2 = (
      (await (
        await apiFetch(
          `/api/sequences/${sequence.id}/enroll`,
          { method: "POST", cookie: ws.owner.cookie, body: { prospectId: p2 } },
          testEnv,
        )
      ).json()) as { enrollment: { id: string } }
    ).enrollment;
    const eSup = (
      (await (
        await apiFetch(
          `/api/sequences/${sequence.id}/enroll`,
          {
            method: "POST",
            cookie: ws.owner.cookie,
            body: { prospectId: pSup },
          },
          testEnv,
        )
      ).json()) as { enrollment: { id: string } }
    ).enrollment;

    // Outside business hours (Saturday 10:00 UTC) -> deferred to Monday 08:30 UTC
    const weekendRes = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: e1.id,
      stepPosition: 1,
      now: new Date("2026-12-26T10:00:00.000Z"),
    });
    expect(weekendRes.outcome).toBe("deferred");
    expect(weekendRes.nextRunAt?.toISOString()).toBe(
      "2026-12-28T08:30:00.000Z",
    );
    expect(getMockSentEmails()).toHaveLength(0);

    // Send p1 inside business hours -> succeeds with custom inboundDomain
    const mondayNow = new Date("2026-12-28T10:00:00.000Z");
    const send1 = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: e1.id,
      stepPosition: 1,
      now: mondayNow,
    });
    expect(send1.outcome).toBe("completed");
    expect(getMockSentEmails()).toHaveLength(1);
    expect(getMockSentEmails()[0].replyTo).toBe(
      `replies+${send1.threadId}@in.agency.com`,
    );

    // Re-running step 1 for e1 (already completed) makes 0 extra sends
    const retry1 = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: e1.id,
      stepPosition: 1,
      now: mondayNow,
    });
    expect(retry1.outcome).toBe("completed");
    expect(getMockSentEmails()).toHaveLength(1);

    // Hourly cap (1/hour) blocks p2 10 minutes later
    const hourlyDeferred = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: e2.id,
      stepPosition: 1,
      now: new Date("2026-12-28T10:10:00.000Z"),
    });
    expect(hourlyDeferred.outcome).toBe("deferred");
    expect(getMockSentEmails()).toHaveLength(1);

    // Suppression added after enrollment aborts delivery cleanly (Review Focus #5)
    await db.insert(suppressions).values({
      id: "sup_race_1",
      workspaceId: "ws_a",
      email: "sup@dental.test",
      emailNormalized: "sup@dental.test",
      reason: "DO_NOT_CONTACT",
    });
    const supAborted = await executeSequenceStepSend(testEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: eSup.id,
      stepPosition: 1,
      now: new Date("2026-12-28T12:00:00.000Z"),
    });
    expect(supAborted.outcome).toBe("stopped");
    const [eSupRow] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, eSup.id));
    expect(eSupRow.status).toBe("STOPPED");
    expect(getMockSentEmails()).toHaveLength(1);
  });

  it("enforces strict cross-workspace 404 isolation across sequences, steps, enrollments, and offer references", async () => {
    const testEnv = makeTestEnv();
    const wsA = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");
    const wsB = await seedWorkspaceWithActors("ws_b", "beta", "Beta Agency");

    const offerRes = await apiFetch(
      "/api/offers",
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: { name: "Alpha Offer", summary: "Only for Alpha" },
      },
      testEnv,
    );
    const { offer } = (await offerRes.json()) as { offer: { id: string } };

    // Workspace B cannot create a sequence referencing Workspace A's offer
    const crossOfferSeq = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: wsB.owner.cookie,
        body: { name: "Hijack Seq", offerId: offer.id },
      },
      testEnv,
    );
    expect(crossOfferSeq.status).toBe(404);

    // Create sequence & step in wsA
    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: { name: "Alpha Seq", offerId: offer.id },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    const stepRes = await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: wsA.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "S",
          bodyTemplate: "B",
        },
      },
      testEnv,
    );
    const { step } = (await stepRes.json()) as { step: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: wsA.owner.cookie },
      testEnv,
    );

    const pA = await seedQualifiedProspect("ws_a", wsA.dentistBusinessTypeId, {
      id: "prs_iso_a",
    });
    const enrRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      { method: "POST", cookie: wsA.owner.cookie, body: { prospectId: pA } },
      testEnv,
    );
    const { enrollment } = (await enrRes.json()) as {
      enrollment: { id: string };
    };

    // Workspace B gets 404 on every wsA resource
    expect(
      (
        await apiFetch(
          `/api/sequences/${sequence.id}`,
          { cookie: wsB.owner.cookie },
          testEnv,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await apiFetch(
          `/api/sequences/${sequence.id}/steps/${step.id}`,
          {
            method: "PATCH",
            cookie: wsB.owner.cookie,
            body: { subjectTemplate: "Hacked" },
          },
          testEnv,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await apiFetch(
          `/api/enrollments/${enrollment.id}/stop`,
          { method: "POST", cookie: wsB.owner.cookie },
          testEnv,
        )
      ).status,
    ).toBe(404);
  });

  it("blocks MEMBER from changing sequence status via PATCH (ARCHIVED/DRAFT -> 403) and allows ADMIN/OWNER", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "RBAC Status Seq" },
      },
      testEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };

    // MEMBER cannot archive via PATCH
    const memberArchive = await apiFetch(
      `/api/sequences/${sequence.id}`,
      {
        method: "PATCH",
        cookie: ws.member.cookie,
        body: { status: "ARCHIVED" },
      },
      testEnv,
    );
    expect(memberArchive.status).toBe(403);

    // MEMBER can still rename without changing status
    const memberRename = await apiFetch(
      `/api/sequences/${sequence.id}`,
      {
        method: "PATCH",
        cookie: ws.member.cookie,
        body: { name: "RBAC Renamed Seq", status: "DRAFT" },
      },
      testEnv,
    );
    expect(memberRename.status).toBe(200);

    // ADMIN can archive via PATCH
    const adminArchive = await apiFetch(
      `/api/sequences/${sequence.id}`,
      {
        method: "PATCH",
        cookie: ws.admin.cookie,
        body: { status: "ARCHIVED" },
      },
      testEnv,
    );
    expect(adminArchive.status).toBe(200);
    expect(
      ((await adminArchive.json()) as { sequence: { status: string } }).sequence
        .status,
    ).toBe("ARCHIVED");

    // MEMBER cannot revert ARCHIVED -> DRAFT via PATCH
    const memberRevert = await apiFetch(
      `/api/sequences/${sequence.id}`,
      {
        method: "PATCH",
        cookie: ws.member.cookie,
        body: { status: "DRAFT" },
      },
      testEnv,
    );
    expect(memberRevert.status).toBe(403);
  });

  it("reconciles un-updated ACTIVE enrollment to COMPLETED during alreadySent crash recovery with 0 duplicate emails, counts BOUNCED in caps, prevents duplicate workflow spawn on resume, and domain-separates fallback tracking secret", async () => {
    const db = createDb(env.DB);
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency", {
      sendingEnabled: true,
      dailySendCap: 1,
      hourlySendCap: 10,
      domainVerifiedAt: "2026-12-01T00:00:00.000Z",
    });

    // 1. Domain-separated fallback tracking secret
    const fallbackEnv = makeTestEnv({
      TRACKING_SECRET: undefined,
      BETTER_AUTH_SECRET: undefined,
    });
    const derivedSecret = resolveTrackingSecret(fallbackEnv);
    expect(derivedSecret).not.toBe(TEST_ENCRYPTION_KEY);
    expect(derivedSecret).toContain("outliaz:unsubscribe:v1:");

    // 2. Track workflow.create calls on resume when existing workflow is already running
    let createCalls = 0;
    const mockWorkflow = {
      async create(opts: { id?: string }) {
        createCalls += 1;
        return { id: opts.id ?? `wf_${createCalls}` };
      },
      async get(id: string) {
        return {
          id,
          async status() {
            return { status: "running" };
          },
          async pause() {},
          async resume() {},
          async terminate() {},
        };
      },
    } as unknown as Workflow;
    const wfEnv = makeTestEnv({ SEQUENCE_WORKFLOW: mockWorkflow });

    const seqRes = await apiFetch(
      "/api/sequences",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { name: "Recovery Seq" },
      },
      wfEnv,
    );
    const { sequence } = (await seqRes.json()) as { sequence: { id: string } };
    const stepRes = await apiFetch(
      `/api/sequences/${sequence.id}/steps`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          stepOrder: 1,
          delayDays: 0,
          subjectTemplate: "Final step",
          bodyTemplate: "Final step body",
        },
      },
      wfEnv,
    );
    const { step } = (await stepRes.json()) as { step: { id: string } };
    await apiFetch(
      `/api/sequences/${sequence.id}/activate`,
      { method: "POST", cookie: ws.owner.cookie },
      wfEnv,
    );

    const pRec = await seedQualifiedProspect("ws_a", ws.dentistBusinessTypeId, {
      id: "prs_crash_rec",
      contactEmail: "crash@dental.test",
    });
    const enrollRes = await apiFetch(
      `/api/sequences/${sequence.id}/enroll`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { prospectId: pRec },
      },
      wfEnv,
    );
    const { enrollment } = (await enrollRes.json()) as {
      enrollment: { id: string };
    };
    expect(createCalls).toBe(1);

    // Pause then resume while existing workflow reports "running" -> must NOT call create() again
    await apiFetch(
      `/api/enrollments/${enrollment.id}/pause`,
      { method: "POST", cookie: ws.owner.cookie },
      wfEnv,
    );
    const resumeRes = await apiFetch(
      `/api/enrollments/${enrollment.id}/resume`,
      { method: "POST", cookie: ws.owner.cookie },
      wfEnv,
    );
    expect(resumeRes.status).toBe(200);
    expect(createCalls).toBe(1);

    // 3. Simulate crash after writing final-step message (status SENT), while enrollment stayed ACTIVE
    // Note: raise dailySendCap to 5 for crash recovery check so cap doesn't defer before idempotency check
    await db
      .update(workspaces)
      .set({ dailySendCap: 5 })
      .where(eq(workspaces.id, "ws_a"));

    await db.insert(threads).values({
      id: "thr_crash_1",
      workspaceId: "ws_a",
      prospectId: pRec,
      enrollmentId: enrollment.id,
      subject: "Final step",
      status: "OPEN",
    });
    await db.insert(messages).values({
      id: "msg_crash_1",
      workspaceId: "ws_a",
      threadId: "thr_crash_1",
      prospectId: pRec,
      enrollmentId: enrollment.id,
      sequenceStepId: step.id,
      direction: "OUTBOUND",
      fromEmail: "sam@agency.com",
      toEmail: "crash@dental.test",
      subject: "Final step",
      bodyText: "Final step body",
      status: "SENT",
      sentAt: "2026-12-28T09:00:00.000Z",
    });

    const recResult = await executeSequenceStepSend(wfEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrollment.id,
      stepPosition: 1,
      now: new Date("2026-12-28T10:00:00.000Z"),
    });
    expect(recResult.outcome).toBe("completed");
    expect(recResult.messageId).toBe("msg_crash_1");
    expect(getMockSentEmails()).toHaveLength(0);

    const [reconciled] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, enrollment.id));
    expect(reconciled.status).toBe("COMPLETED");
    expect(reconciled.completedAt).toBeTruthy();
    expect(reconciled.nextSendAt).toBeNull();

    // 4. Verify BOUNCED outbound messages count toward workspace daily cap
    await db
      .update(workspaces)
      .set({ dailySendCap: 2 })
      .where(eq(workspaces.id, "ws_a"));
    await db.insert(messages).values({
      id: "msg_bounced_1",
      workspaceId: "ws_a",
      threadId: "thr_crash_1",
      direction: "OUTBOUND",
      fromEmail: "sam@agency.com",
      toEmail: "bad@invalid.test",
      subject: "Bounced",
      bodyText: "Bounced",
      status: "BOUNCED",
      sentAt: "2026-12-28T09:30:00.000Z",
    });

    const pCap = await seedQualifiedProspect("ws_a", ws.dentistBusinessTypeId, {
      id: "prs_bounce_cap",
      contactEmail: "cap@dental.test",
    });
    const enrCap = (
      (await (
        await apiFetch(
          `/api/sequences/${sequence.id}/enroll`,
          {
            method: "POST",
            cookie: ws.owner.cookie,
            body: { prospectId: pCap },
          },
          wfEnv,
        )
      ).json()) as { enrollment: { id: string } }
    ).enrollment;

    // 1 SENT + 1 BOUNCED = 2 === dailySendCap (2) -> deferred with 0 sends
    const capRes = await executeSequenceStepSend(wfEnv, db, {
      workspaceId: "ws_a",
      enrollmentId: enrCap.id,
      stepPosition: 1,
      now: new Date("2026-12-28T10:15:00.000Z"),
    });
    expect(capRes.outcome).toBe("deferred");
    expect(getMockSentEmails()).toHaveLength(0);
  });
});
