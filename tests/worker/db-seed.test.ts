import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  businessTypes,
  enrollments,
  industries,
  prospects,
  sequences,
  suppressions,
  webhookEvents,
  workspaceCredentials,
  workspaces,
} from "../../src/db/schema";
import {
  seedLocalDemoWorkspace,
  seedWorkspaceTaxonomy,
} from "../../src/db/seed";

describe("D1 schema, migrations, and workspace taxonomy seeder", () => {
  beforeAll(async () => {
    await applyMigrations(env.DB);
  });

  it("defaults workspaces.sendingEnabled to false", async () => {
    const db = createDb(env.DB);
    const wsId = "ws_default_check";

    await db.insert(workspaces).values({
      id: wsId,
      name: "Default Safety Workspace",
      slug: "default-safety-ws",
    });

    const [ws] = await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, wsId));

    expect(ws).toBeDefined();
    expect(ws.sendingEnabled).toBe(false);
    expect(ws.dailySendCap).toBe(50);
    expect(ws.hourlySendCap).toBe(15);
    expect(ws.timezone).toBe("UTC");
    expect(ws.sendWindowStart).toBe("08:30");
    expect(ws.sendWindowEnd).toBe("17:30");
  });

  it("idempotently seeds 17 industries and 62 business types for a workspace", async () => {
    const db = createDb(env.DB);
    const wsId = "ws_taxonomy_seed";

    await db.insert(workspaces).values({
      id: wsId,
      name: "Taxonomy Seed Workspace",
      slug: "taxonomy-seed-ws",
    });

    await seedWorkspaceTaxonomy(db, wsId);
    await seedWorkspaceTaxonomy(db, wsId);

    const seededIndustries = await db
      .select()
      .from(industries)
      .where(eq(industries.workspaceId, wsId));
    const seededTypes = await db
      .select()
      .from(businessTypes)
      .where(eq(businessTypes.workspaceId, wsId));

    expect(seededIndustries).toHaveLength(17);
    expect(seededTypes).toHaveLength(62);
    expect(seededTypes.every((bt) => bt.isSystem === true)).toBe(true);
  });

  it("enforces partial unique index on (workspace_id, contact_email_normalized)", async () => {
    const db = createDb(env.DB);
    const wsA = "ws_email_a";
    const wsB = "ws_email_b";

    await db.insert(workspaces).values([
      { id: wsA, name: "Workspace A", slug: "ws-email-a" },
      { id: wsB, name: "Workspace B", slug: "ws-email-b" },
    ]);

    // First active prospect in wsA
    await db.insert(prospects).values({
      id: "pros_email_1",
      workspaceId: wsA,
      businessName: "Acme Dental",
      contactEmail: "owner@acmedental.co.uk",
      contactEmailNormalized: "owner@acmedental.co.uk",
    });

    // Duplicate active email in same workspace must fail
    await expect(
      db.insert(prospects).values({
        id: "pros_email_2",
        workspaceId: wsA,
        businessName: "Acme Dental Dup",
        contactEmail: "OWNER@acmedental.co.uk",
        contactEmailNormalized: "owner@acmedental.co.uk",
      }),
    ).rejects.toThrow();

    // Same email in a second workspace must succeed
    await db.insert(prospects).values({
      id: "pros_email_3",
      workspaceId: wsB,
      businessName: "Acme Dental Other WS",
      contactEmail: "owner@acmedental.co.uk",
      contactEmailNormalized: "owner@acmedental.co.uk",
    });

    // Soft-delete the first prospect in wsA, then re-inserting same email must succeed
    await db
      .update(prospects)
      .set({ deletedAt: new Date().toISOString() })
      .where(eq(prospects.id, "pros_email_1"));

    await db.insert(prospects).values({
      id: "pros_email_4",
      workspaceId: wsA,
      businessName: "Acme Dental Recreated",
      contactEmail: "owner@acmedental.co.uk",
      contactEmailNormalized: "owner@acmedental.co.uk",
    });

    const activeInA = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, wsA),
          eq(prospects.contactEmailNormalized, "owner@acmedental.co.uk"),
        ),
      );
    expect(activeInA).toHaveLength(2);
  });

  it("enforces partial unique index on (workspace_id, external_place_id)", async () => {
    const db = createDb(env.DB);
    const wsA = "ws_place_a";
    const wsB = "ws_place_b";

    await db.insert(workspaces).values([
      { id: wsA, name: "Place WS A", slug: "ws-place-a" },
      { id: wsB, name: "Place WS B", slug: "ws-place-b" },
    ]);

    await db.insert(prospects).values({
      id: "pros_place_1",
      workspaceId: wsA,
      businessName: "Place One",
      externalPlaceId: "ChIJ_test_place_123",
    });

    await expect(
      db.insert(prospects).values({
        id: "pros_place_2",
        workspaceId: wsA,
        businessName: "Place One Dup",
        externalPlaceId: "ChIJ_test_place_123",
      }),
    ).rejects.toThrow();

    await db.insert(prospects).values({
      id: "pros_place_3",
      workspaceId: wsB,
      businessName: "Place One Other WS",
      externalPlaceId: "ChIJ_test_place_123",
    });

    await db
      .update(prospects)
      .set({ deletedAt: new Date().toISOString() })
      .where(eq(prospects.id, "pros_place_1"));

    await db.insert(prospects).values({
      id: "pros_place_4",
      workspaceId: wsA,
      businessName: "Place One Recreated",
      externalPlaceId: "ChIJ_test_place_123",
    });
  });

  it("enforces partial unique index on enrollments for concurrent ACTIVE enrollments", async () => {
    const db = createDb(env.DB);
    const wsId = "ws_enroll_check";

    await db.insert(workspaces).values({
      id: wsId,
      name: "Enrollment Check WS",
      slug: "ws-enroll-check",
    });

    await db.insert(prospects).values({
      id: "pros_enroll_1",
      workspaceId: wsId,
      businessName: "Bright Smile Clinic",
    });

    await db.insert(sequences).values([
      {
        id: "seq_1",
        workspaceId: wsId,
        name: "Sequence 1",
        status: "ACTIVE",
      },
      {
        id: "seq_2",
        workspaceId: wsId,
        name: "Sequence 2",
        status: "ACTIVE",
      },
    ]);

    await db.insert(enrollments).values({
      id: "enr_1",
      workspaceId: wsId,
      sequenceId: "seq_1",
      prospectId: "pros_enroll_1",
      status: "ACTIVE",
    });

    // Second concurrent ACTIVE enrollment for the same prospect must fail
    await expect(
      db.insert(enrollments).values({
        id: "enr_2",
        workspaceId: wsId,
        sequenceId: "seq_2",
        prospectId: "pros_enroll_1",
        status: "ACTIVE",
      }),
    ).rejects.toThrow();

    // Stopping the first enrollment allows a new ACTIVE enrollment
    await db
      .update(enrollments)
      .set({ status: "STOPPED", stoppedReason: "Switched sequence" })
      .where(eq(enrollments.id, "enr_1"));

    await db.insert(enrollments).values({
      id: "enr_3",
      workspaceId: wsId,
      sequenceId: "seq_2",
      prospectId: "pros_enroll_1",
      status: "ACTIVE",
    });
  });

  it("enforces workspace-scoped uniqueness on credentials, suppressions, and webhookEvents", async () => {
    const db = createDb(env.DB);
    const wsId = "ws_unique_checks";

    await db.insert(workspaces).values({
      id: wsId,
      name: "Unique Checks WS",
      slug: "ws-unique-checks",
    });

    await db.insert(workspaceCredentials).values({
      id: "cred_1",
      workspaceId: wsId,
      kind: "resend",
      ciphertext: "enc_1",
      iv: "iv_1",
      maskedPreview: "re_...1234",
    });

    await expect(
      db.insert(workspaceCredentials).values({
        id: "cred_2",
        workspaceId: wsId,
        kind: "resend",
        ciphertext: "enc_2",
        iv: "iv_2",
        maskedPreview: "re_...5678",
      }),
    ).rejects.toThrow();

    await db.insert(suppressions).values({
      id: "sup_1",
      workspaceId: wsId,
      email: "optout@example.com",
      emailNormalized: "optout@example.com",
      reason: "UNSUBSCRIBED",
    });

    await expect(
      db.insert(suppressions).values({
        id: "sup_2",
        workspaceId: wsId,
        email: "OPTOUT@example.com",
        emailNormalized: "optout@example.com",
        reason: "BOUNCED",
      }),
    ).rejects.toThrow();

    await db.insert(webhookEvents).values({
      id: "wh_1",
      workspaceId: wsId,
      provider: "resend",
      providerEventId: "evt_abc123",
      eventType: "email.delivered",
      payloadJson: "{}",
    });

    await expect(
      db.insert(webhookEvents).values({
        id: "wh_2",
        workspaceId: wsId,
        provider: "resend",
        providerEventId: "evt_abc123",
        eventType: "email.delivered",
        payloadJson: "{}",
      }),
    ).rejects.toThrow();
  });

  it("idempotently seeds a local demo workspace", async () => {
    const db = createDb(env.DB);

    const first = await seedLocalDemoWorkspace(db);
    const second = await seedLocalDemoWorkspace(db);

    expect(first.workspaceId).toBe(second.workspaceId);
    expect(first.ownerId).toBe(second.ownerId);

    const demoIndustries = await db
      .select()
      .from(industries)
      .where(eq(industries.workspaceId, first.workspaceId));
    const demoTypes = await db
      .select()
      .from(businessTypes)
      .where(eq(businessTypes.workspaceId, first.workspaceId));

    expect(demoIndustries).toHaveLength(17);
    expect(demoTypes).toHaveLength(62);
  });
});
