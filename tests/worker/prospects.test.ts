import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  auditLogs,
  businessTypes,
  enrollments,
  prospects,
  sequences,
  suppressions,
  users,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { seedWorkspaceTaxonomy } from "../../src/db/seed";
import type { Env } from "../../src/server/env";
import { app } from "../../src/server/index";
import { createSessionForUser } from "../../src/server/middleware/session";

const TEST_ENCRYPTION_KEY =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

function makeTestEnv(overrides?: Partial<Env>): Env {
  return {
    ...env,
    APP_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    MOCK_PROVIDERS: "true",
    ...overrides,
  };
}

async function resetTables() {
  await applyMigrations(env.DB);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM suppressions"),
    env.DB.prepare("DELETE FROM enrollments"),
    env.DB.prepare("DELETE FROM sequence_steps"),
    env.DB.prepare("DELETE FROM sequences"),
    env.DB.prepare("DELETE FROM audit_logs"),
    env.DB.prepare("DELETE FROM prospect_events"),
    env.DB.prepare("DELETE FROM prospect_services"),
    env.DB.prepare("DELETE FROM prospect_opportunities"),
    env.DB.prepare("DELETE FROM prospects"),
    env.DB.prepare("DELETE FROM business_types"),
    env.DB.prepare("DELETE FROM industries"),
    env.DB.prepare("DELETE FROM invitations"),
    env.DB.prepare("DELETE FROM workspace_members"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM users"),
  ]);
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
  });

  await seedWorkspaceTaxonomy(db, wsId);

  const ownerId = `usr_${wsId}_owner`;
  const adminId = `usr_${wsId}_admin`;
  const memberId = `usr_${wsId}_member`;

  await db.insert(users).values([
    { id: ownerId, name: `${name} Owner`, email: `owner@${slug}.test`, emailVerified: true },
    { id: adminId, name: `${name} Admin`, email: `admin@${slug}.test`, emailVerified: true },
    { id: memberId, name: `${name} Member`, email: `member@${slug}.test`, emailVerified: true },
  ]);

  await db.insert(workspaceMembers).values([
    { id: `wm_${wsId}_owner`, workspaceId: wsId, userId: ownerId, role: "OWNER", status: "ACTIVE" },
    { id: `wm_${wsId}_admin`, workspaceId: wsId, userId: adminId, role: "ADMIN", status: "ACTIVE" },
    { id: `wm_${wsId}_member`, workspaceId: wsId, userId: memberId, role: "MEMBER", status: "ACTIVE" },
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
    owner: { userId: ownerId, workspaceId: wsId, cookie: `oos_session=${ownerSes.token}` },
    admin: { userId: adminId, workspaceId: wsId, cookie: `oos_session=${adminSes.token}` },
    member: { userId: memberId, workspaceId: wsId, cookie: `oos_session=${memberSes.token}` },
    dentistBusinessTypeId: dentist.id,
  };
}

function apiFetch(
  path: string,
  opts: { method?: string; cookie?: string; body?: unknown },
  testEnv: Env,
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";

  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    testEnv,
  );
}

describe("Prospects API, Taxonomy Management & Gate Enforcement", () => {
  beforeEach(async () => {
    await resetTables();
  });

  it("defaults new prospects to stage NEW, derives companySize, and enforces all 8 Research Gate fields", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // Create minimal prospect with employeeCount so companySize is derived
    const createRes = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Bright Smile Dental",
          website: "https://www.BrightSmile.co.uk/home",
          contactEmail: "  Dr.Jane@BrightSmile.co.uk ",
          employeeCount: 14,
        },
      },
      testEnv,
    );

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;
    expect(created.prospect.stage).toBe("NEW");
    expect(created.prospect.companySize).toBe("SMALL");
    expect(created.prospect.domainNormalized).toBe("brightsmile.co.uk");
    expect(created.prospect.contactEmailNormalized).toBe("dr.jane@brightsmile.co.uk");
    expect(created.prospect.gates.research.passed).toBe(false);

    const prospectId = created.prospect.id as string;

    // Attempt NEW -> RESEARCHED with missing fields -> 422
    const blockedRes = await apiFetch(
      `/api/prospects/${prospectId}/stage`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { to: "RESEARCHED" },
      },
      testEnv,
    );
    expect(blockedRes.status).toBe(422);
    const blockedBody = (await blockedRes.json()) as any;
    expect(blockedBody.missing.length).toBeGreaterThanOrEqual(6);

    // Even OWNER cannot override Research Gate
    const ownerOverrideRes = await apiFetch(
      `/api/prospects/${prospectId}/stage`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          to: "RESEARCHED",
          overrideReason: "Owner trying to bypass research gate completely",
        },
      },
      testEnv,
    );
    expect(ownerOverrideRes.status).toBe(422);

    // Populate all 8 Research Gate fields
    const patchRes = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: {
          industrySlug: "HEALTHCARE",
          businessTypeId: ws.dentistBusinessTypeId,
          companySize: "SMALL",
          opportunities: ["OUTDATED_WEBSITE", "NO_ONLINE_BOOKING"],
          fit: "STRONG",
          countryCode: "GB",
          contactName: "Dr. Jane Smith",
          contactRole: "OWNER",
        },
      },
      testEnv,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as any;
    expect(patched.prospect.gates.research.passed).toBe(true);

    // Now NEW -> RESEARCHED succeeds
    const okRes = await apiFetch(
      `/api/prospects/${prospectId}/stage`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { to: "RESEARCHED" },
      },
      testEnv,
    );
    expect(okRes.status).toBe(200);
    const transitioned = (await okRes.json()) as any;
    expect(transitioned.prospect.stage).toBe("RESEARCHED");
  });

  it("maps selected opportunities into prospect_services via POST /api/prospects/:id/suggest-services", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    const createRes = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Summit Physio",
          opportunities: ["OUTDATED_WEBSITE", "NO_ONLINE_BOOKING", "NO_LEAD_CAPTURE"],
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const { prospect } = (await createRes.json()) as any;

    const suggestRes = await apiFetch(
      `/api/prospects/${prospect.id}/suggest-services`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
      },
      testEnv,
    );
    expect(suggestRes.status).toBe(200);
    const suggestBody = (await suggestRes.json()) as any;
    expect(suggestBody.services).toEqual(
      expect.arrayContaining([
        "WEBSITE_REDESIGN",
        "BOOKING_SYSTEM",
        "LEAD_GENERATION_SYSTEM",
      ]),
    );

    // Hydrated GET reflects persisted services
    const getRes = await apiFetch(
      `/api/prospects/${prospect.id}`,
      { cookie: ws.owner.cookie },
      testEnv,
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as any;
    expect(getBody.prospect.services).toEqual(
      expect.arrayContaining([
        "WEBSITE_REDESIGN",
        "BOOKING_SYSTEM",
        "LEAD_GENERATION_SYSTEM",
      ]),
    );
  });

  it("enforces Qualification Gate, blocks MEMBER override (403), and allows ADMIN/OWNER override with audit log", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // Create prospect with all Research Gate fields, but missing potentialServices & contactEmail (Qualification Gate fails)
    const createRes = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Harbor Clinic",
          industrySlug: "HEALTHCARE",
          businessTypeId: ws.dentistBusinessTypeId,
          companySize: "SMALL",
          opportunities: ["OUTDATED_WEBSITE"],
          fit: "STRONG",
          priority: "HIGH",
          countryCode: "GB",
          contactName: "Alex Brown",
          contactRole: "FOUNDER",
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const { prospect } = (await createRes.json()) as any;

    // Advance NEW -> RESEARCHED
    const resStage = await apiFetch(
      `/api/prospects/${prospect.id}/stage`,
      { method: "POST", cookie: ws.owner.cookie, body: { to: "RESEARCHED" } },
      testEnv,
    );
    expect(resStage.status).toBe(200);

    // Attempt RESEARCHED -> QUALIFIED without override -> 422
    const blockedQual = await apiFetch(
      `/api/prospects/${prospect.id}/stage`,
      { method: "POST", cookie: ws.owner.cookie, body: { to: "QUALIFIED" } },
      testEnv,
    );
    expect(blockedQual.status).toBe(422);
    const blockedQualBody = (await blockedQual.json()) as any;
    expect(blockedQualBody.missing).toEqual(
      expect.arrayContaining([
        "At least one potential service is required",
        "Contact email is required",
      ]),
    );

    // MEMBER override attempt -> 403
    const memberOverride = await apiFetch(
      `/api/prospects/${prospect.id}/stage`,
      {
        method: "POST",
        cookie: ws.member.cookie,
        body: {
          to: "QUALIFIED",
          overrideReason: "Warm referral from existing client, email coming tomorrow",
        },
      },
      testEnv,
    );
    expect(memberOverride.status).toBe(403);

    // ADMIN override with short reason (< 10 chars) -> 400
    const shortReason = await apiFetch(
      `/api/prospects/${prospect.id}/stage`,
      {
        method: "POST",
        cookie: ws.admin.cookie,
        body: {
          to: "QUALIFIED",
          overrideReason: "Too short",
        },
      },
      testEnv,
    );
    expect(shortReason.status).toBe(400);

    // ADMIN override with valid reason (>= 10 chars) -> 200, persists gateOverrideReason + audit_logs
    const reasonText = "Warm referral from existing client, phone outreach approved";
    const adminOverride = await apiFetch(
      `/api/prospects/${prospect.id}/stage`,
      {
        method: "POST",
        cookie: ws.admin.cookie,
        body: {
          to: "QUALIFIED",
          overrideReason: reasonText,
        },
      },
      testEnv,
    );
    expect(adminOverride.status).toBe(200);
    const overrideBody = (await adminOverride.json()) as any;
    expect(overrideBody.prospect.stage).toBe("QUALIFIED");
    expect(overrideBody.prospect.gateOverrideReason).toBe(reasonText);

    const db = createDb(env.DB);
    const logs = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.workspaceId, ws.owner.workspaceId),
          eq(auditLogs.entityId, prospect.id),
        ),
      );
    expect(logs.length).toBeGreaterThanOrEqual(1);
    const overrideLog = logs.find((l) => l.action.includes("OVERRIDE"));
    expect(overrideLog).toBeTruthy();
    expect(overrideLog?.actorUserId).toBe(ws.admin.userId);
  });

  it("enforces DISQUALIFIED priority invariant and stops active enrollments immediately", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    const createRes = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Tiny Shop Ltd",
          contactEmail: "owner@tinyshop.test",
        },
      },
      testEnv,
    );
    const { prospect } = (await createRes.json()) as any;

    // Seed a sequence and an ACTIVE enrollment for this prospect
    const db = createDb(env.DB);
    await db.insert(sequences).values({
      id: "seq_1",
      workspaceId: ws.owner.workspaceId,
      name: "Core Outbound",
      status: "ACTIVE",
    });
    await db.insert(enrollments).values({
      id: "enr_1",
      workspaceId: ws.owner.workspaceId,
      sequenceId: "seq_1",
      prospectId: prospect.id,
      status: "ACTIVE",
      currentStepOrder: 1,
    });

    // PATCH priority=DISQUALIFIED without closedReason -> 400
    const missingReasonRes = await apiFetch(
      `/api/prospects/${prospect.id}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { priority: "DISQUALIFIED" },
      },
      testEnv,
    );
    expect(missingReasonRes.status).toBe(400);

    // Enrollment must still be ACTIVE
    const [stillActive] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, "enr_1"));
    expect(stillActive.status).toBe("ACTIVE");

    // PATCH priority=DISQUALIFIED with closedReason -> 200, forces stage=DISQUALIFIED, stops enrollment
    const disqRes = await apiFetch(
      `/api/prospects/${prospect.id}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { priority: "DISQUALIFIED", closedReason: "Too small" },
      },
      testEnv,
    );
    expect(disqRes.status).toBe(200);
    const disqBody = (await disqRes.json()) as any;
    expect(disqBody.prospect.priority).toBe("DISQUALIFIED");
    expect(disqBody.prospect.stage).toBe("DISQUALIFIED");
    expect(disqBody.prospect.closedReason).toBe("Too small");

    const [stopped] = await db
      .select()
      .from(enrollments)
      .where(eq(enrollments.id, "enr_1"));
    expect(stopped.status).toBe("STOPPED");
    expect(stopped.stoppedReason).toContain("Too small");
  });

  it("enforces strict cross-workspace isolation (404) on prospects and taxonomy", async () => {
    const testEnv = makeTestEnv();
    const wsA = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");
    const wsB = await seedWorkspaceWithActors("ws_b", "beta", "Beta Agency");

    // Workspace B creates a prospect
    const createB = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: wsB.owner.cookie,
        body: { businessName: "Secret Beta Client" },
      },
      testEnv,
    );
    expect(createB.status).toBe(201);
    const prospectBId = ((await createB.json()) as any).prospect.id as string;

    // Workspace A calls GET, PATCH, DELETE, POST .../stage, POST .../suggest-services with Workspace B's ID -> all 404
    const getRes = await apiFetch(
      `/api/prospects/${prospectBId}`,
      { cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(getRes.status).toBe(404);

    const patchRes = await apiFetch(
      `/api/prospects/${prospectBId}`,
      { method: "PATCH", cookie: wsA.owner.cookie, body: { businessName: "Hijacked" } },
      testEnv,
    );
    expect(patchRes.status).toBe(404);

    const stageRes = await apiFetch(
      `/api/prospects/${prospectBId}/stage`,
      { method: "POST", cookie: wsA.owner.cookie, body: { to: "DISQUALIFIED", closedReason: "Nope" } },
      testEnv,
    );
    expect(stageRes.status).toBe(404);

    const deleteRes = await apiFetch(
      `/api/prospects/${prospectBId}`,
      { method: "DELETE", cookie: wsA.owner.cookie },
      testEnv,
    );
    expect(deleteRes.status).toBe(404);

    // Workspace A calling PATCH on Workspace B's businessTypeId -> 404
    const btRes = await apiFetch(
      `/api/taxonomy/business-types/${wsB.dentistBusinessTypeId}`,
      { method: "PATCH", cookie: wsA.owner.cookie, body: { label: "Hijacked Dentist" } },
      testEnv,
    );
    expect(btRes.status).toBe(404);

    // Workspace B's prospect is completely untouched
    const verifyB = await apiFetch(
      `/api/prospects/${prospectBId}`,
      { cookie: wsB.owner.cookie },
      testEnv,
    );
    expect(verifyB.status).toBe(200);
    expect(((await verifyB.json()) as any).prospect.businessName).toBe("Secret Beta Client");
  });

  it("manages taxonomy: creates business types under existing industry and rejects industrySlug mutation with 400", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // GET /api/taxonomy returns 17 industries + 62 business types
    const getRes = await apiFetch(
      "/api/taxonomy",
      { cookie: ws.member.cookie },
      testEnv,
    );
    expect(getRes.status).toBe(200);
    const taxBody = (await getRes.json()) as any;
    expect(taxBody.industries).toHaveLength(17);
    expect(taxBody.businessTypes).toHaveLength(62);

    // Create new business type under existing industry
    const createBt = await apiFetch(
      "/api/taxonomy/business-types",
      {
        method: "POST",
        cookie: ws.member.cookie,
        body: {
          industrySlug: "HEALTHCARE",
          label: "Orthodontic Studio",
        },
      },
      testEnv,
    );
    expect(createBt.status).toBe(201);
    const createdBt = ((await createBt.json()) as any).businessType;
    expect(createdBt.industrySlug).toBe("HEALTHCARE");
    expect(createdBt.slug).toBe("orthodontic-studio");

    // Creating under non-existent industry must fail (400) and never create new industries
    const badInd = await apiFetch(
      "/api/taxonomy/business-types",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          industrySlug: "NON_EXISTENT_INDUSTRY",
          label: "Weird Biz",
        },
      },
      testEnv,
    );
    expect(badInd.status).toBe(400);

    // PATCH business-type attempting to change industrySlug -> 400
    const changeInd = await apiFetch(
      `/api/taxonomy/business-types/${createdBt.id}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: {
          label: "Orthodontic Lab",
          industrySlug: "BEAUTY_WELLNESS",
        },
      },
      testEnv,
    );
    expect(changeInd.status).toBe(400);

    // PATCH business-type renaming works
    const renameBt = await apiFetch(
      `/api/taxonomy/business-types/${createdBt.id}`,
      {
        method: "PATCH",
        cookie: ws.member.cookie,
        body: { label: "Orthodontic Clinic" },
      },
      testEnv,
    );
    expect(renameBt.status).toBe(200);
    expect(((await renameBt.json()) as any).businessType.label).toBe("Orthodontic Clinic");

    // Industry rename: MEMBER -> 403, OWNER -> 200
    const memberRenameInd = await apiFetch(
      "/api/taxonomy/industries/HEALTHCARE",
      { method: "PATCH", cookie: ws.member.cookie, body: { label: "Health & Medical" } },
      testEnv,
    );
    expect(memberRenameInd.status).toBe(403);

    const ownerRenameInd = await apiFetch(
      "/api/taxonomy/industries/HEALTHCARE",
      { method: "PATCH", cookie: ws.owner.cookie, body: { label: "Health & Medical" } },
      testEnv,
    );
    expect(ownerRenameInd.status).toBe(200);
    expect(((await ownerRenameInd.json()) as any).industry.label).toBe("Health & Medical");
  });

  it("supports GET /api/prospects filters/metrics, UNKNOWN opportunity exclusivity, and soft-delete with suppression", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // Create a prospect ready for Research Gate
    const p1Res = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Ready Dental",
          industrySlug: "HEALTHCARE",
          businessTypeId: ws.dentistBusinessTypeId,
          companySize: "SMALL",
          opportunities: ["OUTDATED_WEBSITE"],
          fit: "STRONG",
          countryCode: "GB",
          contactName: "Sarah Lee",
          contactRole: "OWNER",
          contactEmail: "sarah@readydental.test",
        },
      },
      testEnv,
    );
    expect(p1Res.status).toBe(201);
    const p1 = ((await p1Res.json()) as any).prospect;

    // Create an incomplete prospect
    const p2Res = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Incomplete Co",
          contactEmail: "info@incomplete.test",
        },
      },
      testEnv,
    );
    expect(p2Res.status).toBe(201);
    const p2 = ((await p2Res.json()) as any).prospect;

    // UNKNOWN opportunity exclusivity on PATCH -> 400
    const badOpp = await apiFetch(
      `/api/prospects/${p2.id}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { opportunities: ["UNKNOWN", "NO_WEBSITE"] },
      },
      testEnv,
    );
    expect(badOpp.status).toBe(400);

    // GET /api/prospects?readiness=READY returns only p1
    const readyList = await apiFetch(
      "/api/prospects?readiness=READY",
      { cookie: ws.owner.cookie },
      testEnv,
    );
    expect(readyList.status).toBe(200);
    const readyBody = (await readyList.json()) as any;
    expect(readyBody.prospects).toHaveLength(1);
    expect(readyBody.prospects[0].id).toBe(p1.id);
    expect(readyBody.stageCounts.NEW).toBe(2);

    // Soft-delete p2 with suppression tombstone
    const delRes = await apiFetch(
      `/api/prospects/${p2.id}?suppress=true`,
      { method: "DELETE", cookie: ws.owner.cookie },
      testEnv,
    );
    expect(delRes.status).toBe(200);

    // Deleted prospect is excluded from GET /api/prospects and returns 404 on GET /:id
    const afterDelGet = await apiFetch(
      `/api/prospects/${p2.id}`,
      { cookie: ws.owner.cookie },
      testEnv,
    );
    expect(afterDelGet.status).toBe(404);

    const db = createDb(env.DB);
    const [row] = await db.select().from(prospects).where(eq(prospects.id, p2.id));
    expect(row.deletedAt).toBeTruthy();

    const [sup] = await db
      .select()
      .from(suppressions)
      .where(
        and(
          eq(suppressions.workspaceId, ws.owner.workspaceId),
          eq(suppressions.emailNormalized, "info@incomplete.test"),
        ),
      );
    expect(sup).toBeTruthy();
  });

  it("enforces review invariant edge cases: creation DISQUALIFIED, industry/businessType consistency, WON terminal guard, closedReason retention, and reopen priority reset", async () => {
    const testEnv = makeTestEnv();
    const ws = await seedWorkspaceWithActors("ws_a", "alpha", "Alpha Agency");

    // 1. POST /api/prospects rejects priority === DISQUALIFIED with 400
    const badCreate = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Born Disqualified Co",
          priority: "DISQUALIFIED",
        },
      },
      testEnv,
    );
    expect(badCreate.status).toBe(400);

    // Create a valid prospect in HEALTHCARE + dentist
    const createRes = await apiFetch(
      "/api/prospects",
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: {
          businessName: "Invariant Dental",
          industrySlug: "HEALTHCARE",
          businessTypeId: ws.dentistBusinessTypeId,
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const prospectId = ((await createRes.json()) as any).prospect.id as string;

    // 2. PATCH changing industrySlug without updating/clearing existing businessTypeId -> 400
    const mismatchInd = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { industrySlug: "TECHNOLOGY" },
      },
      testEnv,
    );
    expect(mismatchInd.status).toBe(400);

    // Clearing businessTypeId alongside new industrySlug succeeds -> 200
    const clearAndChange = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { industrySlug: "TECHNOLOGY", businessTypeId: null },
      },
      testEnv,
    );
    expect(clearAndChange.status).toBe(200);

    // 4 & 5. Disqualify prospect, verify clearing/shortening closedReason is blocked (400), then reopen DISQUALIFIED -> NEW resets priority to MEDIUM
    const disqRes = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { priority: "DISQUALIFIED", closedReason: "Out of budget" },
      },
      testEnv,
    );
    expect(disqRes.status).toBe(200);

    const clearReasonRes = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { closedReason: null },
      },
      testEnv,
    );
    expect(clearReasonRes.status).toBe(400);

    const shortReasonRes = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { closedReason: "no" },
      },
      testEnv,
    );
    expect(shortReasonRes.status).toBe(400);

    // Reopen DISQUALIFIED -> NEW resets priority to MEDIUM
    const reopenRes = await apiFetch(
      `/api/prospects/${prospectId}/stage`,
      {
        method: "POST",
        cookie: ws.owner.cookie,
        body: { to: "NEW" },
      },
      testEnv,
    );
    expect(reopenRes.status).toBe(200);
    const reopened = ((await reopenRes.json()) as any).prospect;
    expect(reopened.stage).toBe("NEW");
    expect(reopened.priority).toBe("MEDIUM");

    // 3. WON stage is terminal: PATCH priority=DISQUALIFIED returns 422 and preserves stage WON
    const db = createDb(env.DB);
    await db
      .update(prospects)
      .set({ stage: "WON" })
      .where(eq(prospects.id, prospectId));

    const disqWonRes = await apiFetch(
      `/api/prospects/${prospectId}`,
      {
        method: "PATCH",
        cookie: ws.owner.cookie,
        body: { priority: "DISQUALIFIED", closedReason: "Trying to undo won" },
      },
      testEnv,
    );
    expect(disqWonRes.status).toBe(422);

    const [stillWon] = await db
      .select({ stage: prospects.stage, priority: prospects.priority })
      .from(prospects)
      .where(eq(prospects.id, prospectId));
    expect(stillWon.stage).toBe("WON");
    expect(stillWon.priority).not.toBe("DISQUALIFIED");
  });
});
