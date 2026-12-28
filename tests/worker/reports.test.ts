import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  enrollments,
  messages,
  offers,
  prospectEvents,
  prospects,
  sequences,
  sequenceSteps,
  threads,
  users,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { seedWorkspaceTaxonomy } from "../../src/db/seed";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";
import { createSessionForUser } from "../../src/server/middleware/session";
import { STAGES } from "../../src/shared/taxonomy";

function makeTestEnv(): Env {
  return {
    ...env,
    MOCK_PROVIDERS: "true",
    SEQUENCE_WORKFLOW: undefined as unknown as Workflow,
  };
}

async function resetTablesAndR2() {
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

  const listed = await env.FILES.list({ prefix: "workspaces/" });
  for (const obj of listed.objects) {
    await env.FILES.delete(obj.key);
  }
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
}

interface SeededFixture {
  wsA: {
    id: string;
    aliceId: string;
    bobId: string;
    aliceCookie: string;
    bobCookie: string;
    offerWebId: string;
    offerSeoId: string;
  };
  wsB: {
    id: string;
    carolId: string;
    carolCookie: string;
    offerBId: string;
  };
}

async function seedReportsFixture(): Promise<SeededFixture> {
  const db = createDb(env.DB);

  const wsAId = "ws_rep_a";
  const wsBId = "ws_rep_b";
  const aliceId = "usr_alice";
  const bobId = "usr_bob";
  const carolId = "usr_carol";

  await db.insert(workspaces).values([
    {
      id: wsAId,
      name: "Agency Alpha",
      slug: "agency-alpha",
      sendingEnabled: true,
    },
    {
      id: wsBId,
      name: "Agency Beta",
      slug: "agency-beta",
      sendingEnabled: true,
    },
  ]);

  await seedWorkspaceTaxonomy(db, wsAId);
  await seedWorkspaceTaxonomy(db, wsBId);

  await db.insert(users).values([
    { id: aliceId, name: "Alice Owner", email: "alice@alpha.test" },
    { id: bobId, name: "Bob Member", email: "bob@alpha.test" },
    { id: carolId, name: "Carol Beta", email: "carol@beta.test" },
  ]);

  await db.insert(workspaceMembers).values([
    {
      id: "wm_alice",
      workspaceId: wsAId,
      userId: aliceId,
      role: "OWNER",
      status: "ACTIVE",
    },
    {
      id: "wm_bob",
      workspaceId: wsAId,
      userId: bobId,
      role: "MEMBER",
      status: "ACTIVE",
    },
    {
      id: "wm_carol",
      workspaceId: wsBId,
      userId: carolId,
      role: "OWNER",
      status: "ACTIVE",
    },
  ]);

  const aliceSession = await createSessionForUser(db, aliceId, wsAId);
  const bobSession = await createSessionForUser(db, bobId, wsAId);
  const carolSession = await createSessionForUser(db, carolId, wsBId);

  // Offers & Sequences for Workspace A
  const offerWebId = "off_a_web";
  const offerSeoId = "off_a_seo";
  const offerBId = "off_b_only";

  await db.insert(offers).values([
    {
      id: offerWebId,
      workspaceId: wsAId,
      name: "Website Redesign",
      summary: "Modern redesign for local clinics",
    },
    {
      id: offerSeoId,
      workspaceId: wsAId,
      name: "Local SEO Sprint",
      summary: "90-day local search boost",
    },
    {
      id: offerBId,
      workspaceId: wsBId,
      name: "Beta Secret Offer",
      summary: "Workspace B only",
    },
  ]);

  const seqWebId = "seq_a_web";
  const seqSeoId = "seq_a_seo";
  const seqBId = "seq_b_only";

  await db.insert(sequences).values([
    {
      id: seqWebId,
      workspaceId: wsAId,
      offerId: offerWebId,
      name: "Web Redesign Outbound",
      status: "ACTIVE",
    },
    {
      id: seqSeoId,
      workspaceId: wsAId,
      offerId: offerSeoId,
      name: "SEO Sprint Outbound",
      status: "ACTIVE",
    },
    {
      id: seqBId,
      workspaceId: wsBId,
      offerId: offerBId,
      name: "Beta Outbound",
      status: "ACTIVE",
    },
  ]);

  await db.insert(sequenceSteps).values([
    {
      id: "step_a_web_1",
      workspaceId: wsAId,
      sequenceId: seqWebId,
      stepOrder: 1,
      delayDays: 0,
      subjectTemplate: "Quick idea for {{business_name}}",
      bodyTemplate: "Hi {{contact_name}}",
    },
    {
      id: "step_a_seo_1",
      workspaceId: wsAId,
      sequenceId: seqSeoId,
      stepOrder: 1,
      delayDays: 0,
      subjectTemplate: "SEO idea for {{business_name}}",
      bodyTemplate: "Hi {{contact_name}}",
    },
    {
      id: "step_b_1",
      workspaceId: wsBId,
      sequenceId: seqBId,
      stepOrder: 1,
      delayDays: 0,
      subjectTemplate: "Beta subject",
      bodyTemplate: "Beta body",
    },
  ]);

  const recent1d = isoDaysAgo(1);
  const recent2d = isoDaysAgo(2);
  const old20d = isoDaysAgo(20);

  // Workspace A prospects:
  // 7 active/closed non-deleted prospects + 1 soft-deleted prospect:
  //   p_a1: NEW (HEALTHCARE, Alice, 1d ago)
  //   p_a2: RESEARCHED (HEALTHCARE, Alice, 1d ago)
  //   p_a3: QUALIFIED (HOME_SERVICES, Bob, 2d ago)
  //   p_a4: CONTACTED (HOME_SERVICES, Alice, 2d ago) - enrolled in offerWeb
  //   p_a5: REPLIED (HEALTHCARE, Alice, 2d ago) - enrolled in offerWeb
  //   p_a6: MEETING (PROFESSIONAL_SERVICES, Bob, 2d ago) - enrolled in offerSeo
  //   p_a7: WON (HEALTHCARE, Alice, 20d ago) - enrolled in offerWeb (OLD > 7d!)
  //   p_a_del: QUALIFIED (HEALTHCARE, Alice, 1d ago, deletedAt set -> MUST BE EXCLUDED)
  const wsAProspects = [
    {
      id: "p_a1",
      workspaceId: wsAId,
      businessName: "Alpha Dental Care",
      industrySlug: "HEALTHCARE",
      companySize: "SMALL",
      fit: "GOOD",
      priority: "MEDIUM",
      stage: "NEW",
      contactName: "Dr. Amy",
      contactEmail: "amy@alphadental.test",
      contactEmailNormalized: "amy@alphadental.test",
      ownerUserId: aliceId,
      createdAt: recent1d,
      updatedAt: recent1d,
    },
    {
      id: "p_a2",
      workspaceId: wsAId,
      businessName: '=SUM(A1:A2), "Quoted" Clinic',
      industrySlug: "HEALTHCARE",
      companySize: "SMALL_MEDIUM",
      fit: "STRONG",
      priority: "HIGH",
      stage: "RESEARCHED",
      contactName: "+1-555-0199",
      contactEmail: "info@formula-clinic.test",
      contactEmailNormalized: "info@formula-clinic.test",
      contactRole: "OWNER",
      contactQuality: "VERIFIED",
      ownerUserId: aliceId,
      createdAt: recent1d,
      updatedAt: recent1d,
    },
    {
      id: "p_a3",
      workspaceId: wsAId,
      businessName: "-Rapid Plumbing",
      industrySlug: "HOME_SERVICES",
      companySize: "MICRO",
      fit: "STRONG",
      priority: "HIGH",
      stage: "QUALIFIED",
      contactName: "@rapidbob",
      contactEmail: "bob@rapidplumb.test",
      contactEmailNormalized: "bob@rapidplumb.test",
      contactRole: "MANAGING_DIRECTOR",
      contactQuality: "VERIFIED",
      ownerUserId: bobId,
      createdAt: recent2d,
      updatedAt: recent2d,
    },
    {
      id: "p_a4",
      workspaceId: wsAId,
      businessName: "Spark Electric Co",
      industrySlug: "HOME_SERVICES",
      companySize: "SMALL",
      fit: "GOOD",
      priority: "MEDIUM",
      stage: "CONTACTED",
      contactName: "Sam Spark",
      contactEmail: "sam@spark.test",
      contactEmailNormalized: "sam@spark.test",
      ownerUserId: aliceId,
      createdAt: recent2d,
      updatedAt: recent2d,
    },
    {
      id: "p_a5",
      workspaceId: wsAId,
      businessName: "Bright Smile Physio",
      industrySlug: "HEALTHCARE",
      companySize: "SMALL",
      fit: "STRONG",
      priority: "HIGH",
      stage: "REPLIED",
      contactName: "Nina Bright",
      contactEmail: "nina@brightsmile.test",
      contactEmailNormalized: "nina@brightsmile.test",
      ownerUserId: aliceId,
      createdAt: recent2d,
      updatedAt: recent2d,
    },
    {
      id: "p_a6",
      workspaceId: wsAId,
      businessName: "Meridian Law Partners",
      industrySlug: "PROFESSIONAL_SERVICES",
      companySize: "MEDIUM",
      fit: "STRONG",
      priority: "HIGH",
      stage: "MEETING",
      contactName: "Leo Meridian",
      contactEmail: "leo@meridianlaw.test",
      contactEmailNormalized: "leo@meridianlaw.test",
      ownerUserId: bobId,
      createdAt: recent2d,
      updatedAt: recent2d,
    },
    {
      id: "p_a7",
      workspaceId: wsAId,
      businessName: "Legacy Med Group",
      industrySlug: "HEALTHCARE",
      companySize: "MEDIUM",
      fit: "STRONG",
      priority: "HIGH",
      stage: "WON",
      contactName: "Dana Legacy",
      contactEmail: "dana@legacymed.test",
      contactEmailNormalized: "dana@legacymed.test",
      ownerUserId: aliceId,
      createdAt: old20d,
      updatedAt: old20d,
    },
    {
      id: "p_a_del",
      workspaceId: wsAId,
      businessName: "Deleted Clinic",
      industrySlug: "HEALTHCARE",
      stage: "QUALIFIED",
      ownerUserId: aliceId,
      deletedAt: recent1d,
      createdAt: recent1d,
      updatedAt: recent1d,
    },
  ];
  for (const row of wsAProspects) {
    await db.insert(prospects).values(row);
  }

  // Workspace B prospects (must NEVER leak into Workspace A reports or exports)
  await db.insert(prospects).values([
    {
      id: "p_b1",
      workspaceId: wsBId,
      businessName: "Beta Top Secret Corp",
      industrySlug: "TECHNOLOGY",
      stage: "WON",
      contactName: "Secret CEO",
      contactEmail: "ceo@betasecret.test",
      contactEmailNormalized: "ceo@betasecret.test",
      ownerUserId: carolId,
      createdAt: recent1d,
      updatedAt: recent1d,
    },
    {
      id: "p_b2",
      workspaceId: wsBId,
      businessName: "Beta Pipeline LLC",
      industrySlug: "HEALTHCARE",
      stage: "MEETING",
      contactName: "Beta VP",
      contactEmail: "vp@betapipeline.test",
      contactEmailNormalized: "vp@betapipeline.test",
      ownerUserId: carolId,
      createdAt: recent1d,
      updatedAt: recent1d,
    },
  ]);

  // Enrollments
  await db.insert(enrollments).values([
    {
      id: "enr_a4",
      workspaceId: wsAId,
      sequenceId: seqWebId,
      prospectId: "p_a4",
      status: "ACTIVE",
      enrolledByUserId: aliceId,
      enrolledAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "enr_a5",
      workspaceId: wsAId,
      sequenceId: seqWebId,
      prospectId: "p_a5",
      status: "REPLIED",
      enrolledByUserId: aliceId,
      enrolledAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "enr_a6",
      workspaceId: wsAId,
      sequenceId: seqSeoId,
      prospectId: "p_a6",
      status: "REPLIED",
      enrolledByUserId: bobId,
      enrolledAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "enr_a7",
      workspaceId: wsAId,
      sequenceId: seqWebId,
      prospectId: "p_a7",
      status: "REPLIED",
      enrolledByUserId: aliceId,
      enrolledAt: old20d,
      createdAt: old20d,
    },
    {
      id: "enr_b1",
      workspaceId: wsBId,
      sequenceId: seqBId,
      prospectId: "p_b1",
      status: "REPLIED",
      enrolledByUserId: carolId,
      enrolledAt: recent1d,
      createdAt: recent1d,
    },
  ]);

  // Threads
  await db.insert(threads).values([
    {
      id: "thr_a4",
      workspaceId: wsAId,
      prospectId: "p_a4",
      enrollmentId: "enr_a4",
      assignedUserId: aliceId,
      subject: "Quick idea for Spark Electric Co",
      status: "OPEN",
      lastMessageAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "thr_a5",
      workspaceId: wsAId,
      prospectId: "p_a5",
      enrollmentId: "enr_a5",
      assignedUserId: aliceId,
      subject: "Quick idea for Bright Smile Physio",
      status: "WAITING",
      lastMessageAt: recent1d,
      createdAt: recent2d,
    },
    {
      id: "thr_a6",
      workspaceId: wsAId,
      prospectId: "p_a6",
      enrollmentId: "enr_a6",
      assignedUserId: bobId,
      subject: "SEO idea for Meridian Law Partners",
      status: "REPLIED",
      lastMessageAt: recent1d,
      createdAt: recent2d,
    },
    {
      id: "thr_a7",
      workspaceId: wsAId,
      prospectId: "p_a7",
      enrollmentId: "enr_a7",
      assignedUserId: aliceId,
      subject: "Quick idea for Legacy Med Group",
      status: "CLOSED",
      lastMessageAt: old20d,
      createdAt: old20d,
    },
    {
      id: "thr_b1",
      workspaceId: wsBId,
      prospectId: "p_b1",
      enrollmentId: "enr_b1",
      assignedUserId: carolId,
      subject: "Beta thread",
      status: "REPLIED",
      lastMessageAt: recent1d,
      createdAt: recent1d,
    },
  ]);

  // Messages:
  // Workspace A outbound (4 sent emails total; 3 within 7d, 1 at 20d):
  //   m_a4_out: SENT (enr_a4 / offerWeb, recent2d, not opened)
  //   m_a5_out: OPENED (enr_a5 / offerWeb, recent2d, openedAt set)
  //   m_a6_out: CLICKED (enr_a6 / offerSeo, recent2d, openedAt + clickedAt set)
  //   m_a7_out: OPENED (enr_a7 / offerWeb, old20d, openedAt set)
  //   m_a_queued: QUEUED (not counted as sent!)
  // Workspace A inbound (3 replies total; 2 within 7d, 1 at 20d):
  //   m_a5_in: INBOUND (p_a5, enr_a5, recent1d)
  //   m_a6_in: INBOUND (p_a6, enr_a6, recent1d)
  //   m_a7_in: INBOUND (p_a7, enr_a7, old20d)
  // Workspace B messages (must NOT be counted in Workspace A):
  //   m_b1_out: CLICKED (recent1d)
  //   m_b1_in: INBOUND (recent1d)
  const allMessages: Array<typeof messages.$inferInsert> = [
    {
      id: "m_a4_out",
      workspaceId: wsAId,
      threadId: "thr_a4",
      prospectId: "p_a4",
      enrollmentId: "enr_a4",
      sentByUserId: aliceId,
      direction: "OUTBOUND",
      fromEmail: "alice@alpha.test",
      toEmail: "sam@spark.test",
      subject: "Quick idea for Spark Electric Co",
      status: "DELIVERED",
      sentAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "m_a5_out",
      workspaceId: wsAId,
      threadId: "thr_a5",
      prospectId: "p_a5",
      enrollmentId: "enr_a5",
      sentByUserId: aliceId,
      direction: "OUTBOUND",
      fromEmail: "alice@alpha.test",
      toEmail: "nina@brightsmile.test",
      subject: "Quick idea for Bright Smile Physio",
      status: "OPENED",
      sentAt: recent2d,
      openedAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "m_a6_out",
      workspaceId: wsAId,
      threadId: "thr_a6",
      prospectId: "p_a6",
      enrollmentId: "enr_a6",
      sentByUserId: bobId,
      direction: "OUTBOUND",
      fromEmail: "bob@alpha.test",
      toEmail: "leo@meridianlaw.test",
      subject: "SEO idea for Meridian Law Partners",
      status: "CLICKED",
      sentAt: recent2d,
      openedAt: recent2d,
      clickedAt: recent2d,
      createdAt: recent2d,
    },
    {
      id: "m_a7_out",
      workspaceId: wsAId,
      threadId: "thr_a7",
      prospectId: "p_a7",
      enrollmentId: "enr_a7",
      sentByUserId: aliceId,
      direction: "OUTBOUND",
      fromEmail: "alice@alpha.test",
      toEmail: "dana@legacymed.test",
      subject: "Quick idea for Legacy Med Group",
      status: "OPENED",
      sentAt: old20d,
      openedAt: old20d,
      createdAt: old20d,
    },
    {
      id: "m_a_queued",
      workspaceId: wsAId,
      threadId: "thr_a4",
      prospectId: "p_a4",
      enrollmentId: "enr_a4",
      sentByUserId: aliceId,
      direction: "OUTBOUND",
      fromEmail: "alice@alpha.test",
      toEmail: "sam@spark.test",
      subject: "Follow-up",
      status: "QUEUED",
      createdAt: recent1d,
    },
    {
      id: "m_a5_in",
      workspaceId: wsAId,
      threadId: "thr_a5",
      prospectId: "p_a5",
      enrollmentId: "enr_a5",
      direction: "INBOUND",
      fromEmail: "nina@brightsmile.test",
      toEmail: "alice@alpha.test",
      subject: "Re: Quick idea for Bright Smile Physio",
      status: "RECEIVED",
      receivedAt: recent1d,
      createdAt: recent1d,
    },
    {
      id: "m_a6_in",
      workspaceId: wsAId,
      threadId: "thr_a6",
      prospectId: "p_a6",
      enrollmentId: "enr_a6",
      direction: "INBOUND",
      fromEmail: "leo@meridianlaw.test",
      toEmail: "bob@alpha.test",
      subject: "Re: SEO idea for Meridian Law Partners",
      status: "RECEIVED",
      receivedAt: recent1d,
      createdAt: recent1d,
    },
    {
      id: "m_a7_in",
      workspaceId: wsAId,
      threadId: "thr_a7",
      prospectId: "p_a7",
      enrollmentId: "enr_a7",
      direction: "INBOUND",
      fromEmail: "dana@legacymed.test",
      toEmail: "alice@alpha.test",
      subject: "Re: Quick idea for Legacy Med Group",
      status: "RECEIVED",
      receivedAt: old20d,
      createdAt: old20d,
    },
    {
      id: "m_b1_out",
      workspaceId: wsBId,
      threadId: "thr_b1",
      prospectId: "p_b1",
      enrollmentId: "enr_b1",
      sentByUserId: carolId,
      direction: "OUTBOUND",
      fromEmail: "carol@beta.test",
      toEmail: "ceo@betasecret.test",
      subject: "Beta subject",
      status: "CLICKED",
      sentAt: recent1d,
      openedAt: recent1d,
      clickedAt: recent1d,
      createdAt: recent1d,
    },
    {
      id: "m_b1_in",
      workspaceId: wsBId,
      threadId: "thr_b1",
      prospectId: "p_b1",
      enrollmentId: "enr_b1",
      direction: "INBOUND",
      fromEmail: "ceo@betasecret.test",
      toEmail: "carol@beta.test",
      subject: "Re: Beta subject",
      status: "RECEIVED",
      receivedAt: recent1d,
      createdAt: recent1d,
    },
  ];
  for (const row of allMessages) {
    await db.insert(messages).values(row);
  }

  // Prospect events for inbox replies handled
  await db.insert(prospectEvents).values([
    {
      id: "pe_a5_reply",
      workspaceId: wsAId,
      prospectId: "p_a5",
      actorUserId: aliceId,
      kind: "INBOX_REPLY_SENT",
      payloadJson: JSON.stringify({ threadId: "thr_a5" }),
      createdAt: recent1d,
    },
    {
      id: "pe_a7_reply",
      workspaceId: wsAId,
      prospectId: "p_a7",
      actorUserId: aliceId,
      kind: "INBOX_REPLY_SENT",
      payloadJson: JSON.stringify({ threadId: "thr_a7" }),
      createdAt: old20d,
    },
  ]);

  return {
    wsA: {
      id: wsAId,
      aliceId,
      bobId,
      aliceCookie: `oos_session=${aliceSession.token}`,
      bobCookie: `oos_session=${bobSession.token}`,
      offerWebId,
      offerSeoId,
    },
    wsB: {
      id: wsBId,
      carolId,
      carolCookie: `oos_session=${carolSession.token}`,
      offerBId,
    },
  };
}

describe("Reports & Analytics Aggregation API", () => {
  beforeEach(async () => {
    await resetTablesAndR2();
  });

  it("rejects unauthenticated requests with 401", async () => {
    const testEnv = makeTestEnv();

    const getRes = await app.request("/api/reports", { method: "GET" }, testEnv);
    expect(getRes.status).toBe(401);

    const exportRes = await app.request(
      "/api/reports/export",
      { method: "POST" },
      testEnv,
    );
    expect(exportRes.status).toBe(401);
  });

  it("GET /api/reports?range=all returns exact workspace-scoped aggregations with zero cross-workspace leakage", async () => {
    const fx = await seedReportsFixture();
    const testEnv = makeTestEnv();

    const res = await app.request(
      "/api/reports?range=all",
      {
        method: "GET",
        headers: { cookie: fx.wsA.aliceCookie },
      },
      testEnv,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      range: string;
      totals: {
        totalProspects: number;
        activePipeline: number;
        sentEmails: number;
        openedEmails: number;
        clickedEmails: number;
        repliedProspects: number;
        meetingsBooked: number;
        wonDeals: number;
        openRate: number;
        replyRate: number;
      };
      funnel: Array<{
        stage: string;
        label: string;
        count: number;
        sharePct: number;
      }>;
      byOffer: Array<{
        offerId: string;
        offerName: string;
        enrolled: number;
        sent: number;
        opened: number;
        replied: number;
        meetings: number;
        replyRate: number;
      }>;
      byIndustry: Array<{
        industrySlug: string;
        industryLabel: string;
        prospects: number;
        qualified: number;
        sent: number;
        replied: number;
        meetings: number;
        replyRate: number;
      }>;
      bySeat: Array<{
        userId: string;
        name: string;
        role: string;
        researched: number;
        qualified: number;
        contacted: number;
        repliesHandled: number;
        meetings: number;
      }>;
    };

    expect(body.range).toBe("all");

    // Totals: 7 non-deleted Workspace A prospects (p_a_del excluded, wsB excluded)
    // Active pipeline: 6 (all except WON p_a7)
    // Sent emails: 4 (m_a4_out, m_a5_out, m_a6_out, m_a7_out; m_a_queued excluded)
    // Opened: 3 (m_a5_out, m_a6_out, m_a7_out) -> 75%
    // Clicked: 1 (m_a6_out)
    // Replied prospects: 3 (p_a5, p_a6, p_a7) -> 75%
    // Meetings booked: 2 (p_a6 MEETING + p_a7 WON)
    // Won deals: 1 (p_a7)
    expect(body.totals).toEqual({
      totalProspects: 7,
      activePipeline: 6,
      sentEmails: 4,
      openedEmails: 3,
      clickedEmails: 1,
      repliedProspects: 3,
      meetingsBooked: 2,
      wonDeals: 1,
      openRate: 75,
      replyRate: 75,
    });

    // Funnel: all 11 canonical stages with clean human labels
    expect(body.funnel).toHaveLength(STAGES.length);
    expect(body.funnel.map((f) => f.stage)).toEqual([...STAGES]);
    const funnelByStage = Object.fromEntries(
      body.funnel.map((f) => [f.stage, f]),
    );
    expect(funnelByStage.NEW).toEqual({
      stage: "NEW",
      label: "New",
      count: 1,
      sharePct: 14.3,
    });
    expect(funnelByStage.FOLLOW_UP).toEqual({
      stage: "FOLLOW_UP",
      label: "Follow-up",
      count: 0,
      sharePct: 0,
    });
    expect(funnelByStage.WON).toEqual({
      stage: "WON",
      label: "Won",
      count: 1,
      sharePct: 14.3,
    });

    // By Offer: only Workspace A offers (no Beta Secret Offer)
    expect(body.byOffer).toHaveLength(2);
    expect(body.byOffer.some((o) => o.offerId === fx.wsB.offerBId)).toBe(false);
    const webOffer = body.byOffer.find((o) => o.offerId === fx.wsA.offerWebId);
    const seoOffer = body.byOffer.find((o) => o.offerId === fx.wsA.offerSeoId);
    expect(webOffer).toEqual({
      offerId: fx.wsA.offerWebId,
      offerName: "Website Redesign",
      enrolled: 3,
      sent: 3,
      opened: 2,
      replied: 2,
      meetings: 1,
      replyRate: 66.7,
    });
    expect(seoOffer).toEqual({
      offerId: fx.wsA.offerSeoId,
      offerName: "Local SEO Sprint",
      enrolled: 1,
      sent: 1,
      opened: 1,
      replied: 1,
      meetings: 1,
      replyRate: 100,
    });

    // By Industry: HEALTHCARE (4), HOME_SERVICES (2), PROFESSIONAL_SERVICES (1); ZERO TECHNOLOGY from wsB
    expect(body.byIndustry.some((i) => i.industrySlug === "TECHNOLOGY")).toBe(
      false,
    );
    const healthcare = body.byIndustry.find(
      (i) => i.industrySlug === "HEALTHCARE",
    );
    expect(healthcare).toEqual({
      industrySlug: "HEALTHCARE",
      industryLabel: "Healthcare",
      prospects: 4,
      qualified: 2,
      sent: 2,
      replied: 2,
      meetings: 1,
      replyRate: 100,
    });
    const homeServices = body.byIndustry.find(
      (i) => i.industrySlug === "HOME_SERVICES",
    );
    expect(homeServices).toEqual({
      industrySlug: "HOME_SERVICES",
      industryLabel: "Home Services",
      prospects: 2,
      qualified: 2,
      sent: 1,
      replied: 0,
      meetings: 0,
      replyRate: 0,
    });
    const profServices = body.byIndustry.find(
      (i) => i.industrySlug === "PROFESSIONAL_SERVICES",
    );
    expect(profServices).toEqual({
      industrySlug: "PROFESSIONAL_SERVICES",
      industryLabel: "Professional Services",
      prospects: 1,
      qualified: 1,
      sent: 1,
      replied: 1,
      meetings: 1,
      replyRate: 100,
    });

    // By Seat: Alice & Bob only (no Carol from wsB)
    expect(body.bySeat).toHaveLength(2);
    expect(body.bySeat.some((s) => s.userId === fx.wsB.carolId)).toBe(false);
    const aliceSeat = body.bySeat.find((s) => s.userId === fx.wsA.aliceId);
    const bobSeat = body.bySeat.find((s) => s.userId === fx.wsA.bobId);
    expect(aliceSeat).toEqual({
      userId: fx.wsA.aliceId,
      name: "Alice Owner",
      role: "OWNER",
      researched: 4, // p_a2, p_a4, p_a5, p_a7
      qualified: 3, // p_a4, p_a5, p_a7
      contacted: 3, // p_a4, p_a5, p_a7
      repliesHandled: 2, // thr_a5, thr_a7
      meetings: 1, // p_a7
    });
    expect(bobSeat).toEqual({
      userId: fx.wsA.bobId,
      name: "Bob Member",
      role: "MEMBER",
      researched: 2, // p_a3, p_a6
      qualified: 2, // p_a3, p_a6
      contacted: 1, // p_a6
      repliesHandled: 1, // thr_a6
      meetings: 1, // p_a6
    });
  });

  it("GET /api/reports?range=7d excludes records older than 7 days and invalid range returns 400", async () => {
    const fx = await seedReportsFixture();
    const testEnv = makeTestEnv();

    // Default range is 30d (includes 20d-old p_a7)
    const defaultRes = await app.request(
      "/api/reports",
      {
        method: "GET",
        headers: { cookie: fx.wsA.aliceCookie },
      },
      testEnv,
    );
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as {
      range: string;
      totals: { totalProspects: number; wonDeals: number; sentEmails: number };
    };
    expect(defaultBody.range).toBe("30d");
    expect(defaultBody.totals.totalProspects).toBe(7);
    expect(defaultBody.totals.wonDeals).toBe(1);
    expect(defaultBody.totals.sentEmails).toBe(4);

    // 7d range excludes p_a7, enr_a7, m_a7_out, m_a7_in (all 20 days old)
    const res7d = await app.request(
      "/api/reports?range=7d",
      {
        method: "GET",
        headers: { cookie: fx.wsA.aliceCookie },
      },
      testEnv,
    );
    expect(res7d.status).toBe(200);
    const body7d = (await res7d.json()) as {
      range: string;
      totals: {
        totalProspects: number;
        activePipeline: number;
        sentEmails: number;
        openedEmails: number;
        clickedEmails: number;
        repliedProspects: number;
        meetingsBooked: number;
        wonDeals: number;
        openRate: number;
        replyRate: number;
      };
      byOffer: Array<{ offerId: string; enrolled: number; sent: number; replied: number }>;
    };
    expect(body7d.range).toBe("7d");
    expect(body7d.totals).toEqual({
      totalProspects: 6,
      activePipeline: 6,
      sentEmails: 3,
      openedEmails: 2,
      clickedEmails: 1,
      repliedProspects: 2,
      meetingsBooked: 1,
      wonDeals: 0,
      openRate: 66.7,
      replyRate: 66.7,
    });
    const webOffer7d = body7d.byOffer.find(
      (o) => o.offerId === fx.wsA.offerWebId,
    );
    expect(webOffer7d?.enrolled).toBe(2);
    expect(webOffer7d?.sent).toBe(2);
    expect(webOffer7d?.replied).toBe(1);

    // Invalid range returns 400
    const badRes = await app.request(
      "/api/reports?range=999d",
      {
        method: "GET",
        headers: { cookie: fx.wsA.aliceCookie },
      },
      testEnv,
    );
    expect(badRes.status).toBe(400);
  });

  it("POST /api/reports/export streams RFC 4180 formula-safe CSV with human labels, zero cross-workspace rows, and persists to R2", async () => {
    const fx = await seedReportsFixture();
    const testEnv = makeTestEnv();

    const res = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ type: "prospects", range: "all" }),
      },
      testEnv,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const disposition = res.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(
      /^attachment; filename="outliaz-prospects-\d{4}-\d{2}-\d{2}\.csv"$/,
    );

    const csvText = await res.text();

    // Workspace A prospects present, Workspace B and soft-deleted prospects absent
    expect(csvText).toContain("Alpha Dental Care");
    expect(csvText).toContain("Meridian Law Partners");
    expect(csvText).not.toContain("Beta Top Secret Corp");
    expect(csvText).not.toContain("Beta Pipeline LLC");
    expect(csvText).not.toContain("Deleted Clinic");

    // Human-readable labels instead of raw DB slugs
    expect(csvText).toContain("Healthcare");
    expect(csvText).toContain("Professional Services");
    expect(csvText).toContain("Small–Medium");
    expect(csvText).toContain("Managing Director");
    expect(csvText).not.toContain("PROFESSIONAL_SERVICES");
    expect(csvText).not.toContain("SMALL_MEDIUM");
    expect(csvText).not.toContain("MANAGING_DIRECTOR");

    // Formula-injection neutralization (=, +, -, @) + RFC 4180 quoting for commas/quotes
    expect(csvText).toContain(`"'=SUM(A1:A2), ""Quoted"" Clinic"`);
    expect(csvText).toContain("'+1-555-0199");
    expect(csvText).toContain("'-Rapid Plumbing");
    expect(csvText).toContain("'@rapidbob");

    // Persisted in R2 under workspaces/:workspaceId/exports/:exportId.csv
    const r2ListA = await env.FILES.list({
      prefix: `workspaces/${fx.wsA.id}/exports/`,
    });
    expect(r2ListA.objects).toHaveLength(1);
    expect(r2ListA.objects[0].key).toMatch(
      new RegExp(`^workspaces/${fx.wsA.id}/exports/exp_[a-f0-9]+\\.csv$`),
    );

    const storedObj = await env.FILES.get(r2ListA.objects[0].key);
    expect(storedObj).not.toBeNull();
    expect(await storedObj!.text()).toBe(csvText);

    // Zero exports stored under Workspace B prefix
    const r2ListB = await env.FILES.list({
      prefix: `workspaces/${fx.wsB.id}/exports/`,
    });
    expect(r2ListB.objects).toHaveLength(0);
  });

  it("POST /api/reports/export supports funnel, offers, seats types, stage filtering, and validates bad inputs", async () => {
    const fx = await seedReportsFixture();
    const testEnv = makeTestEnv();

    // Stage filter on prospects export
    const stageRes = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          type: "prospects",
          range: "all",
          stage: "MEETING",
        }),
      },
      testEnv,
    );
    expect(stageRes.status).toBe(200);
    const stageCsv = await stageRes.text();
    expect(stageCsv).toContain("Meridian Law Partners");
    expect(stageCsv).not.toContain("Alpha Dental Care");

    // Funnel export
    const funnelRes = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ type: "funnel", range: "all" }),
      },
      testEnv,
    );
    expect(funnelRes.status).toBe(200);
    expect(funnelRes.headers.get("content-disposition")).toMatch(
      /^attachment; filename="outliaz-funnel-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const funnelCsv = await funnelRes.text();
    expect(funnelCsv).toContain("Follow-up");

    // Offers export
    const offersRes = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ type: "offers", range: "all" }),
      },
      testEnv,
    );
    expect(offersRes.status).toBe(200);
    const offersCsv = await offersRes.text();
    expect(offersCsv).toContain("Website Redesign");
    expect(offersCsv).not.toContain("Beta Secret Offer");

    // Seats export
    const seatsRes = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ type: "seats", range: "all" }),
      },
      testEnv,
    );
    expect(seatsRes.status).toBe(200);
    const seatsCsv = await seatsRes.text();
    expect(seatsCsv).toContain("Alice Owner");
    expect(seatsCsv).toContain("Bob Member");
    expect(seatsCsv).not.toContain("Carol Beta");

    // Invalid type returns 400
    const badRes = await app.request(
      "/api/reports/export",
      {
        method: "POST",
        headers: {
          cookie: fx.wsA.aliceCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ type: "invalid_type" }),
      },
      testEnv,
    );
    expect(badRes.status).toBe(400);
  });
});
