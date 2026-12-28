import { env } from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { applyMigrations } from "../../src/db/migrate-helper";
import {
  importBatches,
  prospects,
  sourceRuns,
  suppressions,
  users,
  workspaceCredentials,
  workspaceMembers,
  workspaces,
} from "../../src/db/schema";
import { seedWorkspaceTaxonomy } from "../../src/db/seed";
import { encryptSecret } from "../../src/server/crypto/vault";
import type { Env } from "../../src/server/env";
import { processImportChunk } from "../../src/server/imports/consumer";
import { MAX_IMPORT_BYTES } from "../../src/server/imports/parser";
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
    env.DB.prepare("DELETE FROM import_row_errors"),
    env.DB.prepare("DELETE FROM import_batches"),
    env.DB.prepare("DELETE FROM source_runs"),
    env.DB.prepare("DELETE FROM lead_sources"),
    env.DB.prepare("DELETE FROM suppressions"),
    env.DB.prepare("DELETE FROM enrollments"),
    env.DB.prepare("DELETE FROM audit_logs"),
    env.DB.prepare("DELETE FROM prospect_events"),
    env.DB.prepare("DELETE FROM prospect_services"),
    env.DB.prepare("DELETE FROM prospect_opportunities"),
    env.DB.prepare("DELETE FROM prospects"),
    env.DB.prepare("DELETE FROM business_types"),
    env.DB.prepare("DELETE FROM industries"),
    env.DB.prepare("DELETE FROM workspace_credentials"),
    env.DB.prepare("DELETE FROM invitations"),
    env.DB.prepare("DELETE FROM workspace_members"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM workspaces"),
    env.DB.prepare("DELETE FROM users"),
  ]);
}

async function clearR2Prefix(prefix: string) {
  const listed = await env.FILES.list({ prefix });
  if (listed.objects.length > 0) {
    await env.FILES.delete(listed.objects.map((o) => o.key));
  }
}

interface TestActor {
  userId: string;
  workspaceId: string;
  cookie: string;
}

async function seedWorkspaceActor(
  wsId: string,
  slug: string,
  name: string,
): Promise<TestActor> {
  const db = createDb(env.DB);
  await db.insert(workspaces).values({ id: wsId, name, slug });
  await seedWorkspaceTaxonomy(db, wsId);

  const userId = `usr_${wsId}_owner`;
  await db.insert(users).values({
    id: userId,
    name: `${name} Owner`,
    email: `owner@${slug}.test`,
    emailVerified: true,
  });
  await db.insert(workspaceMembers).values({
    id: `wm_${wsId}_owner`,
    workspaceId: wsId,
    userId,
    role: "OWNER",
    status: "ACTIVE",
  });

  const ses = await createSessionForUser(db, userId, wsId);
  return {
    userId,
    workspaceId: wsId,
    cookie: `oos_session=${ses.token}`,
  };
}

function apiFetch(
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  },
  testEnv: Env,
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }

  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: opts.method ?? "GET",
      headers,
      body:
        opts.rawBody !== undefined
          ? opts.rawBody
          : opts.body !== undefined
            ? JSON.stringify(opts.body)
            : undefined,
    }),
    testEnv,
  );
}

async function signHmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("R2 Lead Imports, Queue Consumer, Apify Connector & Signed Ingest", () => {
  let wsA: TestActor;
  let wsB: TestActor;
  let testEnv: Env;

  beforeEach(async () => {
    await resetTables();
    await clearR2Prefix("workspaces/");
    wsA = await seedWorkspaceActor("ws_alpha", "alpha", "Alpha Workspace");
    wsB = await seedWorkspaceActor("ws_beta", "beta", "Beta Workspace");
    testEnv = makeTestEnv();
  });

  it("rejects oversized uploads (>10 MB) with 413 and writes nothing to R2", async () => {
    const oversized = "a".repeat(MAX_IMPORT_BYTES + 1024);

    const res = await apiFetch(
      "/api/imports/upload",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          filename: "huge.csv",
          format: "csv",
          content: `name,email\n${oversized},a@test.com\n`,
        },
      },
      testEnv,
    );

    expect(res.status).toBe(413);
    const listed = await env.FILES.list({
      prefix: `workspaces/${wsA.workspaceId}/imports/`,
    });
    expect(listed.objects).toHaveLength(0);
  });

  it("rejects over-row-limit uploads (>20,000 rows) with 400 and writes nothing to R2", async () => {
    const lines = ["name,email"];
    for (let i = 0; i < 20_001; i++) {
      lines.push(`Co ${i},u${i}@t.co`);
    }
    const content = lines.join("\n");

    const res = await apiFetch(
      "/api/imports/upload",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          filename: "too-many.csv",
          format: "csv",
          content,
        },
      },
      testEnv,
    );

    expect(res.status).toBe(400);
    const listed = await env.FILES.list({
      prefix: `workspaces/${wsA.workspaceId}/imports/`,
    });
    expect(listed.objects).toHaveLength(0);
  });

  it("runs upload -> preview -> confirm -> idempotent chunk consumer with suppression, dedupe, metadata preservation, and errors.csv", async () => {
    const db = createDb(env.DB);

    // Seed a suppressed email in wsA
    await db.insert(suppressions).values({
      id: "sup_1",
      workspaceId: wsA.workspaceId,
      email: "blocked@example.com",
      emailNormalized: "blocked@example.com",
      reason: "UNSUBSCRIBED",
    });

    const csv =
      "\uFEFFbusiness_name,contact_email,website,google_place_id,employees,google_rating,custom_tag\n" +
      'Apex Dental,hello@apex.test,https://www.apex.test,place_001,15,4.9,vip\n' +
      'Suppressed Clinic,BLOCKED@example.com,https://sup.test,place_002,5,4.2,skip\n' +
      'Duplicate Email Co,HELLO@apex.test,https://dup1.test,place_003,10,4.1,dup\n' +
      'Duplicate Place Co,other@apex.test,https://dup2.test,place_001,10,4.0,dup\n' +
      ',missing-name@apex.test,https://bad.test,place_004,3,3.5,err\n' +
      'No Email Shop,,https://noemail.test,,2,4.8,keep\n';

    const uploadRes = await apiFetch(
      "/api/imports/upload",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          filename: "us-dentists.csv",
          format: "csv",
          content: csv,
        },
      },
      testEnv,
    );
    expect(uploadRes.status).toBe(201);
    const uploadData = (await uploadRes.json()) as {
      batchId: string;
      totalRows: number;
      previewRows: Array<{ line: number; data: Record<string, unknown> }>;
      headers: string[];
      suggestedMapping: Record<string, string>;
      parseErrors: unknown[];
    };

    expect(uploadData.batchId).toBeTruthy();
    expect(uploadData.totalRows).toBe(6);
    expect(uploadData.previewRows.length).toBeLessThanOrEqual(200);
    expect(uploadData.previewRows.length).toBe(6);
    expect(uploadData.suggestedMapping.business_name).toBe("businessName");
    expect(uploadData.suggestedMapping.contact_email).toBe("contactEmail");
    expect(uploadData.suggestedMapping.google_place_id).toBe("externalPlaceId");

    // Verify raw file stored in workspace-scoped R2 key
    const r2Obj = await env.FILES.get(
      `workspaces/${wsA.workspaceId}/imports/${uploadData.batchId}`,
    );
    expect(r2Obj).not.toBeNull();

    // Confirm import (without inferring countryCode from filename "us-dentists.csv")
    const confirmRes = await apiFetch(
      `/api/imports/${uploadData.batchId}/confirm`,
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          mapping: uploadData.suggestedMapping,
        },
      },
      testEnv,
    );
    expect(confirmRes.status).toBe(200);
    const confirmData = (await confirmRes.json()) as {
      status: string;
      chunksEnqueued: number;
    };
    expect(confirmData.status).toBe("QUEUED");
    expect(confirmData.chunksEnqueued).toBe(1);

    // Run chunk consumer
    const chunkMsg = {
      workspaceId: wsA.workspaceId,
      batchId: uploadData.batchId,
      chunkIndex: 0,
      startRow: 0,
      endRow: 6,
    };
    const firstRun = await processImportChunk(testEnv, chunkMsg);
    expect(firstRun).toEqual({
      imported: 2,
      duplicates: 2,
      invalid: 1,
      skipped: 1,
    });

    // Verify prospects created
    const createdProspects = await db
      .select()
      .from(prospects)
      .where(eq(prospects.workspaceId, wsA.workspaceId));
    expect(createdProspects).toHaveLength(2);

    const apex = createdProspects.find((p) => p.businessName === "Apex Dental");
    expect(apex).toBeDefined();
    expect(apex?.stage).toBe("NEW");
    expect(apex?.fit).toBe("UNKNOWN");
    expect(apex?.contactability).toBe("OK");
    expect(apex?.countryCode).toBeNull(); // never inferred from filename
    expect(apex?.companySize).toBe("SMALL"); // 15 employees -> SMALL
    expect(apex?.domainNormalized).toBe("apex.test");
    const meta = JSON.parse(apex?.sourceMetadataJson ?? "{}");
    expect(meta.google_rating).toBe("4.9");
    expect(meta.custom_tag).toBe("vip");

    // Re-running the exact same chunk must be idempotent (0 new rows, 0 new duplicates)
    const secondRun = await processImportChunk(testEnv, chunkMsg);
    expect(secondRun).toEqual({
      imported: 0,
      duplicates: 0,
      invalid: 0,
      skipped: 0,
    });

    const prospectsAfterRetry = await db
      .select()
      .from(prospects)
      .where(eq(prospects.workspaceId, wsA.workspaceId));
    expect(prospectsAfterRetry).toHaveLength(2);

    const [batchRow] = await db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, uploadData.batchId));
    expect(batchRow.status).toBe("COMPLETED");
    expect(batchRow.createdCount).toBe(2);
    expect(batchRow.duplicateCount).toBe(2);
    expect(batchRow.errorCount).toBe(1);

    // GET /api/imports/:batchId/errors.csv returns valid CSV with failed row line & reason
    const errCsvRes = await apiFetch(
      `/api/imports/${uploadData.batchId}/errors.csv`,
      { cookie: wsA.cookie },
      testEnv,
    );
    expect(errCsvRes.status).toBe(200);
    expect(errCsvRes.headers.get("content-type")).toContain("text/csv");
    const errCsvText = await errCsvRes.text();
    expect(errCsvText).toContain("line,reason,raw");
    expect(errCsvText).toContain("6,"); // line 6 had missing business_name
    expect(errCsvText.toLowerCase()).toContain("businessname");

    // Cross-workspace GET /api/imports/:batchId returns 404
    const crossWsRes = await apiFetch(
      `/api/imports/${uploadData.batchId}`,
      { cookie: wsB.cookie },
      testEnv,
    );
    expect(crossWsRes.status).toBe(404);
  });

  it("authenticates POST /api/ingest/leads/:workspaceId via HMAC-SHA256 and dedupes on repeat", async () => {
    const db = createDb(env.DB);
    const secret = "whsec_super_secret_ingest_key_12345";
    const encrypted = await encryptSecret(secret, TEST_ENCRYPTION_KEY);

    await db.insert(workspaceCredentials).values({
      id: "cred_wh_alpha",
      workspaceId: wsA.workspaceId,
      kind: "WEBHOOK_INGEST_SECRET",
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      maskedPreview: encrypted.maskedPreview,
    });

    const payload = JSON.stringify({
      leads: [
        {
          business_name: "Webhook Plumbing",
          email: "owner@webhookplumbing.test",
          website: "https://webhookplumbing.test",
          external_field: "from-zapier",
        },
      ],
    });

    // Missing signature -> 401
    const noSigRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: payload,
        headers: { "content-type": "application/json" },
      },
      testEnv,
    );
    expect(noSigRes.status).toBe(401);

    // Invalid signature -> 401
    const badSigRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: payload,
        headers: {
          "content-type": "application/json",
          "x-outliaz-signature": "00000000000000000000000000000000",
        },
      },
      testEnv,
    );
    expect(badSigRes.status).toBe(401);

    // Valid signature -> 200 and creates NEW prospect
    const validSig = await signHmacSha256Hex(secret, payload);
    const okRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: payload,
        headers: {
          "content-type": "application/json",
          "x-outliaz-signature": validSig,
        },
      },
      testEnv,
    );
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as {
      imported: number;
      duplicates: number;
    };
    expect(okData.imported).toBe(1);
    expect(okData.duplicates).toBe(0);

    const [created] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, wsA.workspaceId),
          eq(prospects.contactEmailNormalized, "owner@webhookplumbing.test"),
        ),
      );
    expect(created).toBeDefined();
    expect(created.stage).toBe("NEW");
    expect(created.fit).toBe("UNKNOWN");
    expect(created.contactability).toBe("OK");
    expect(JSON.parse(created.sourceMetadataJson ?? "{}").external_field).toBe(
      "from-zapier",
    );

    // Repeat with same payload -> deduped
    const repeatRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: payload,
        headers: {
          "content-type": "application/json",
          "x-outliaz-signature": `sha256=${validSig}`,
        },
      },
      testEnv,
    );
    expect(repeatRes.status).toBe(200);
    const repeatData = (await repeatRes.json()) as {
      imported: number;
      duplicates: number;
    };
    expect(repeatData.imported).toBe(0);
    expect(repeatData.duplicates).toBe(1);
  });

  it("creates an Apify lead source and runs mock dataset import into R2 and prospects", async () => {
    const createRes = await apiFetch(
      "/api/sources",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          name: "Austin Dentists Apify",
          kind: "APIFY",
          config: { datasetId: "mock-dataset-1" },
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const { source } = (await createRes.json()) as { source: { id: string } };

    const listRes = await apiFetch("/api/sources", { cookie: wsA.cookie }, testEnv);
    expect(listRes.status).toBe(200);
    const { sources } = (await listRes.json()) as { sources: Array<{ id: string }> };
    expect(sources.some((s) => s.id === source.id)).toBe(true);

    const runRes = await apiFetch(
      `/api/sources/apify/${source.id}/run`,
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {},
      },
      testEnv,
    );
    expect(runRes.status).toBe(200);
    const runData = (await runRes.json()) as {
      batchId: string;
      discoveredCount: number;
      createdCount: number;
    };
    expect(runData.batchId).toBeTruthy();
    expect(runData.discoveredCount).toBeGreaterThan(0);
    expect(runData.createdCount).toBe(runData.discoveredCount);
  });

  it("caps previewRows at 200 on multipart upload, lists batches, and acks messages via handleImportQueueBatch", async () => {
    const lines = ["name,email"];
    for (let i = 1; i <= 210; i++) {
      lines.push(`Studio ${i},s${i}@studio.test`);
    }
    const form = new FormData();
    form.append(
      "file",
      new File([lines.join("\n")], "studios.csv", { type: "text/csv" }),
    );

    const uploadRes = await app.fetch(
      new Request("http://localhost/api/imports/upload", {
        method: "POST",
        headers: { cookie: wsA.cookie },
        body: form,
      }),
      testEnv,
    );
    expect(uploadRes.status).toBe(201);
    const uploadData = (await uploadRes.json()) as {
      batchId: string;
      totalRows: number;
      previewRows: unknown[];
      suggestedMapping: Record<string, string>;
    };
    expect(uploadData.totalRows).toBe(210);
    expect(uploadData.previewRows).toHaveLength(200);

    // Cross-workspace errors.csv returns 404
    const crossErrRes = await apiFetch(
      `/api/imports/${uploadData.batchId}/errors.csv`,
      { cookie: wsB.cookie },
      testEnv,
    );
    expect(crossErrRes.status).toBe(404);

    // List batches for wsA
    const listRes = await apiFetch("/api/imports", { cookie: wsA.cookie }, testEnv);
    expect(listRes.status).toBe(200);
    const { batches } = (await listRes.json()) as {
      batches: Array<{ id: string }>;
    };
    expect(batches.some((b) => b.id === uploadData.batchId)).toBe(true);

    // Confirm and run via handleImportQueueBatch
    const confirmRes = await apiFetch(
      `/api/imports/${uploadData.batchId}/confirm`,
      {
        method: "POST",
        cookie: wsA.cookie,
        body: { mapping: uploadData.suggestedMapping, targetCountry: "US" },
      },
      testEnv,
    );
    expect(confirmRes.status).toBe(200);
    const { chunks } = (await confirmRes.json()) as {
      chunks: Array<{
        workspaceId: string;
        batchId: string;
        chunkIndex: number;
        startRow: number;
        endRow: number;
      }>;
    };
    expect(chunks).toHaveLength(1);

    const { handleImportQueueBatch } = await import(
      "../../src/server/imports/consumer"
    );
    let acked = 0;
    let retried = 0;
    await handleImportQueueBatch(
      {
        queue: "outliaz-os-imports",
        messages: chunks.map((body, idx) => ({
          id: `msg_${idx}`,
          timestamp: new Date(),
          attempts: 1,
          body,
          ack: () => {
            acked += 1;
          },
          retry: () => {
            retried += 1;
          },
        })),
        ackAll: () => {},
        retryAll: () => {},
      } as unknown as MessageBatch<(typeof chunks)[number]>,
      testEnv,
    );

    expect(acked).toBe(1);
    expect(retried).toBe(0);

    const detailRes = await apiFetch(
      `/api/imports/${uploadData.batchId}`,
      { cookie: wsA.cookie },
      testEnv,
    );
    expect(detailRes.status).toBe(200);
    const { batch } = (await detailRes.json()) as {
      batch: { status: string; createdCount: number; processedRows: number };
    };
    expect(batch.status).toBe("COMPLETED");
    expect(batch.createdCount).toBe(210);
    expect(batch.processedRows).toBe(210);
  });

  it("merges concurrent multi-chunk (>500 rows) imports via CAS without lost updates", async () => {
    const lines = ["name,email,ignored_col,extra_col"];
    for (let i = 1; i <= 520; i++) {
      lines.push(`Clinic ${i},c${i}@clinic.test,secret_${i},tag_${i}`);
    }

    const uploadRes = await apiFetch(
      "/api/imports/upload",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          filename: "multi-chunk.csv",
          format: "csv",
          content: lines.join("\n"),
        },
      },
      testEnv,
    );
    expect(uploadRes.status).toBe(201);
    const { batchId, suggestedMapping } = (await uploadRes.json()) as {
      batchId: string;
      suggestedMapping: Record<string, string>;
    };

    const confirmRes = await apiFetch(
      `/api/imports/${batchId}/confirm`,
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          mapping: { ...suggestedMapping, ignored_col: "ignore" },
        },
      },
      testEnv,
    );
    expect(confirmRes.status).toBe(200);
    const { chunks } = (await confirmRes.json()) as {
      chunks: Array<{
        workspaceId: string;
        batchId: string;
        chunkIndex: number;
        startRow: number;
        endRow: number;
      }>;
    };
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toMatchObject({ chunkIndex: 0, startRow: 0, endRow: 500 });
    expect(chunks[1]).toMatchObject({ chunkIndex: 1, startRow: 500, endRow: 520 });

    // Run both chunks concurrently to exercise CAS merge
    const [res0, res1] = await Promise.all([
      processImportChunk(testEnv, chunks[0]),
      processImportChunk(testEnv, chunks[1]),
    ]);
    expect(res0.imported).toBe(500);
    expect(res1.imported).toBe(20);

    const db = createDb(env.DB);
    const [batchRow] = await db
      .select()
      .from(importBatches)
      .where(eq(importBatches.id, batchId));
    expect(batchRow.status).toBe("COMPLETED");
    expect(batchRow.processedRows).toBe(520);
    expect(batchRow.createdCount).toBe(520);
    expect(batchRow.completedAt).not.toBeNull();

    // Verify "ignore" mapping was omitted from sourceMetadataJson while extra_col was kept
    const [sample] = await db
      .select()
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, wsA.workspaceId),
          eq(prospects.contactEmailNormalized, "c1@clinic.test"),
        ),
      );
    const meta = JSON.parse(sample.sourceMetadataJson ?? "{}");
    expect(meta.extra_col).toBe("tag_1");
    expect(meta.ignored_col).toBeUndefined();
  });

  it("transitions async Apify source_runs from QUEUED (completedAt null) to COMPLETED after chunk finishes", async () => {
    const db = createDb(env.DB);

    // Reject invalid configJson on POST /api/sources
    const badCfgRes = await apiFetch(
      "/api/sources",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: { name: "Bad Config", kind: "APIFY", configJson: "{not-json" },
      },
      testEnv,
    );
    expect(badCfgRes.status).toBe(400);

    const createRes = await apiFetch(
      "/api/sources",
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {
          name: "Async Apify Source",
          kind: "APIFY",
          configJson: JSON.stringify({ datasetId: "ds_async_1" }),
        },
      },
      testEnv,
    );
    expect(createRes.status).toBe(201);
    const { source } = (await createRes.json()) as { source: { id: string } };

    // Pre-seed one duplicate email so duplicateCount === 1 and createdCount === 2
    await db.insert(prospects).values({
      id: "prs_existing_dup",
      workspaceId: wsA.workspaceId,
      businessName: "Existing Dental",
      contactEmail: "frontdesk@clearviewdental.test",
      contactEmailNormalized: "frontdesk@clearviewdental.test",
      stage: "NEW",
      fit: "UNKNOWN",
      contactability: "OK",
    });

    const runRes = await apiFetch(
      `/api/sources/apify/${source.id}/run?inline=false`,
      {
        method: "POST",
        cookie: wsA.cookie,
        body: {},
      },
      testEnv,
    );
    expect(runRes.status).toBe(200);
    const runData = (await runRes.json()) as {
      run: { id: string; status: string; completedAt: string | null };
      chunks: Array<{
        workspaceId: string;
        batchId: string;
        chunkIndex: number;
        startRow: number;
        endRow: number;
      }>;
    };
    expect(runData.run.status).toBe("QUEUED");
    expect(runData.run.completedAt).toBeNull();
    expect(runData.chunks).toHaveLength(1);

    // Run queued chunk consumer
    await processImportChunk(testEnv, runData.chunks[0]);

    const [completedRun] = await db
      .select()
      .from(sourceRuns)
      .where(
        and(
          eq(sourceRuns.id, runData.run.id),
          eq(sourceRuns.workspaceId, wsA.workspaceId),
        ),
      );
    expect(completedRun.status).toBe("COMPLETED");
    expect(completedRun.completedAt).not.toBeNull();
    expect(completedRun.createdCount).toBe(2);
    expect(completedRun.duplicateCount).toBe(1);
  });

  it("validates webhook mapping and counts non-object leads entries as invalid", async () => {
    const db = createDb(env.DB);
    const secret = "whsec_validation_test_secret";
    const encrypted = await encryptSecret(secret, TEST_ENCRYPTION_KEY);

    await db.insert(workspaceCredentials).values({
      id: "cred_wh_val",
      workspaceId: wsA.workspaceId,
      kind: "WEBHOOK_INGEST_SECRET",
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      maskedPreview: encrypted.maskedPreview,
    });

    // Invalid mapping value -> 400
    const badMapBody = JSON.stringify({
      leads: [{ name: "Valid Co" }],
      mapping: { name: 123 },
    });
    const badMapRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: badMapBody,
        headers: {
          "content-type": "application/json",
          "x-outliaz-signature": await signHmacSha256Hex(secret, badMapBody),
        },
      },
      testEnv,
    );
    expect(badMapRes.status).toBe(400);

    // Non-object entries in leads array are counted as invalid instead of dropped
    const mixedBody = JSON.stringify({
      leads: [
        { business_name: "Good Lead", email: "good@lead.test" },
        "not-an-object",
        null,
        ["an", "array"],
      ],
    });
    const mixedRes = await apiFetch(
      `/api/ingest/leads/${wsA.workspaceId}`,
      {
        method: "POST",
        rawBody: mixedBody,
        headers: {
          "content-type": "application/json",
          "x-outliaz-signature": await signHmacSha256Hex(secret, mixedBody),
        },
      },
      testEnv,
    );
    expect(mixedRes.status).toBe(200);
    const mixedData = (await mixedRes.json()) as {
      imported: number;
      invalid: number;
      errors: Array<{ index: number; reason: string }>;
    };
    expect(mixedData.imported).toBe(1);
    expect(mixedData.invalid).toBe(3);
    expect(mixedData.errors.map((e) => e.index)).toEqual([1, 2, 3]);
  });
});
