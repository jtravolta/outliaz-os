import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb } from "../../db/client";
import {
  importBatches,
  importRowErrors,
  leadSources,
  sourceRuns,
  workspaces,
} from "../../db/schema";
import { getWorkspaceCredential, randomHex, sha256Hex } from "../crypto/vault";
import { type Env, log } from "../env";
import {
  buildImportErrorsR2Key,
  buildImportR2Key,
  type ImportChunkMessage,
  ingestSingleLead,
  insertRowErrorsBatched,
  loadWorkspaceIngestSets,
  processImportChunk,
  type StoredImportConfig,
} from "../imports/consumer";
import {
  formatErrorCsv,
  IMPORT_CHUNK_SIZE,
  type ImportFormat,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  parseImportFile,
  suggestFieldMapping,
} from "../imports/parser";
import { type AppEnv, requireSession } from "../middleware/session";
import { getWorkspaceObjectText, putWorkspaceObject } from "../storage/files";

const PREVIEW_ROW_LIMIT = 200;
const mappingRecordSchema = z.record(z.string(), z.string());

const uploadJsonSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  format: z.enum(["csv", "json", "jsonl"]).optional(),
  content: z.string(),
});

const confirmImportSchema = z.object({
  targetCountry: z
    .string()
    .trim()
    .length(2, "targetCountry must be an ISO-3166-1 alpha-2 code")
    .transform((v) => v.toUpperCase())
    .optional()
    .nullable()
    .or(z.literal("").transform(() => null)),
  mapping: mappingRecordSchema,
});

const createSourceSchema = z.object({
  name: z.string().trim().min(1).max(160),
  kind: z.enum(["APIFY", "WEBHOOK", "CSV"]),
  config: z.record(z.string(), z.unknown()).optional(),
  configJson: z.string().optional().nullable(),
  enabled: z.boolean().optional().default(true),
});

const apifyRunSchema = z.object({
  datasetId: z.string().trim().min(1).optional(),
  query: z.string().trim().max(255).optional(),
  targetCountry: z
    .string()
    .trim()
    .length(2)
    .transform((v) => v.toUpperCase())
    .optional()
    .nullable(),
});

function inferImportFormat(
  filename: string,
  explicit?: string | null,
): ImportFormat | null {
  if (explicit === "csv" || explicit === "json" || explicit === "jsonl") {
    return explicit;
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) return "jsonl";
  if (lower.endsWith(".json")) return "json";
  return null;
}

async function computeHmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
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
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a.toLowerCase());
  const bBytes = new TextEncoder().encode(b.toLowerCase());
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

// ============================================================================
// /api/imports/*
// ============================================================================

export const importsRoutes = new Hono<AppEnv>();

importsRoutes.use("*", requireSession);

importsRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const batches = await db
    .select()
    .from(importBatches)
    .where(eq(importBatches.workspaceId, session.workspaceId))
    .orderBy(desc(importBatches.createdAt));

  return c.json({ batches }, 200);
});

importsRoutes.post("/upload", async (c) => {
  const session = c.get("session");
  const contentType = c.req.header("content-type") ?? "";

  let filename: string;
  let format: ImportFormat | null = null;
  let content: string;
  let byteLength: number;

  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData().catch(() => null);
    if (!form) {
      return c.json({ error: "Invalid multipart form data" }, 400);
    }
    const fileField = form.get("file");
    if (!(fileField instanceof File)) {
      return c.json({ error: "Missing file field in multipart upload" }, 400);
    }
    if (fileField.size > MAX_IMPORT_BYTES) {
      return c.json(
        { error: "Import file exceeds maximum size of 10 MB" },
        413,
      );
    }
    filename = fileField.name || "import.csv";
    const explicitFormat = form.get("format");
    format = inferImportFormat(
      filename,
      typeof explicitFormat === "string" ? explicitFormat : null,
    );
    content = await fileField.text();
    byteLength = new TextEncoder().encode(content).byteLength;
  } else {
    const rawBody = await c.req.json().catch(() => null);
    const parsedBody = uploadJsonSchema.safeParse(rawBody);
    if (!parsedBody.success) {
      return c.json(
        { error: "Invalid upload payload", details: parsedBody.error.flatten() },
        400,
      );
    }
    filename = parsedBody.data.filename;
    format = inferImportFormat(filename, parsedBody.data.format);
    content = parsedBody.data.content;
    byteLength = new TextEncoder().encode(content).byteLength;
  }

  if (byteLength > MAX_IMPORT_BYTES) {
    return c.json(
      { error: "Import file exceeds maximum size of 10 MB" },
      413,
    );
  }

  if (!format) {
    return c.json(
      { error: "Unsupported import format; expected csv, json, or jsonl" },
      400,
    );
  }

  const parsed = parseImportFile(content, format);
  const logicalRowCount = parsed.rows.length + parsed.parseErrors.length;
  if (parsed.rows.length > MAX_IMPORT_ROWS || logicalRowCount > MAX_IMPORT_ROWS) {
    return c.json(
      {
        error: `Import exceeds maximum limit of ${MAX_IMPORT_ROWS.toLocaleString()} rows`,
      },
      400,
    );
  }

  const batchId = `imp_${randomHex(12)}`;
  const r2Key = buildImportR2Key(session.workspaceId, batchId);

  // Store raw file in workspace-scoped storage key only after all limits pass
  await putWorkspaceObject(c.env, r2Key, content, {
    customMetadata: {
      workspaceId: session.workspaceId,
      batchId,
      format,
      filename,
    },
  });

  const db = createDb(c.env.DB);
  const storedConfig: StoredImportConfig = {
    format,
    mapping: parsed.suggestedMapping,
    parseErrorCount: parsed.parseErrors.length,
    completedChunks: {},
  };

  await db.insert(importBatches).values({
    id: batchId,
    workspaceId: session.workspaceId,
    uploadedByUserId: session.userId,
    fileName: filename,
    r2Key,
    status: "PREVIEW",
    totalRows: parsed.rows.length,
    processedRows: 0,
    createdCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    errorCount: parsed.parseErrors.length,
    columnMappingJson: JSON.stringify(storedConfig),
  });

  // Persist any initial parse errors in batches so errors.csv includes them
  if (parsed.parseErrors.length > 0) {
    const parseErrorRows = await Promise.all(
      parsed.parseErrors.map(async (err) => {
        const errHash = await sha256Hex(
          `${session.workspaceId}:${batchId}:parse:${err.line}`,
        );
        return {
          id: `ierr_${errHash.slice(0, 24)}`,
          workspaceId: session.workspaceId,
          batchId,
          rowNumber: err.line,
          rawRowJson: err.raw ?? null,
          errorMessage: err.reason,
        };
      }),
    );
    await insertRowErrorsBatched(db, parseErrorRows);
  }

  return c.json(
    {
      batchId,
      filename,
      format,
      totalRows: parsed.rows.length,
      previewRows: parsed.rows.slice(0, PREVIEW_ROW_LIMIT),
      headers: parsed.headers,
      suggestedMapping: parsed.suggestedMapping,
      parseErrors: parsed.parseErrors,
    },
    201,
  );
});

importsRoutes.post("/:batchId/confirm", async (c) => {
  const session = c.get("session");
  const batchId = c.req.param("batchId");
  const db = createDb(c.env.DB);

  const [batch] = await db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, batchId),
        eq(importBatches.workspaceId, session.workspaceId),
      ),
    );

  if (!batch) {
    return c.json({ error: "Import batch not found" }, 404);
  }

  if (batch.status !== "PREVIEW" && batch.status !== "PENDING") {
    return c.json(
      { error: `Import batch cannot be confirmed from status ${batch.status}` },
      409,
    );
  }

  const rawBody = await c.req.json().catch(() => null);
  const parsedBody = confirmImportSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return c.json(
      {
        error: "Invalid confirm payload",
        details: parsedBody.error.flatten(),
      },
      400,
    );
  }

  const existingConfig: StoredImportConfig = batch.columnMappingJson
    ? (JSON.parse(batch.columnMappingJson) as StoredImportConfig)
    : { format: "csv", mapping: {}, completedChunks: {} };

  const totalChunks =
    batch.totalRows === 0
      ? 0
      : Math.ceil(batch.totalRows / IMPORT_CHUNK_SIZE);

  const updatedConfig: StoredImportConfig = {
    ...existingConfig,
    mapping: parsedBody.data.mapping,
    targetCountry: parsedBody.data.targetCountry ?? null,
    totalChunks,
    completedChunks: {},
  };

  const nowIso = new Date().toISOString();
  const nextStatus = totalChunks === 0 ? "COMPLETED" : "QUEUED";

  await db
    .update(importBatches)
    .set({
      status: nextStatus,
      columnMappingJson: JSON.stringify(updatedConfig),
      completedAt: totalChunks === 0 ? nowIso : null,
    })
    .where(
      and(
        eq(importBatches.id, batchId),
        eq(importBatches.workspaceId, session.workspaceId),
      ),
    );

  const chunks: ImportChunkMessage[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const startRow = i * IMPORT_CHUNK_SIZE;
    const endRow = Math.min((i + 1) * IMPORT_CHUNK_SIZE, batch.totalRows);
    const msg: ImportChunkMessage = {
      workspaceId: session.workspaceId,
      batchId,
      chunkIndex: i,
      startRow,
      endRow,
    };
    chunks.push(msg);
    if (c.env.IMPORT_QUEUE) {
      await c.env.IMPORT_QUEUE.send(msg);
    }
  }

  const inline = c.req.query("inline") === "true";
  if (inline) {
    for (const msg of chunks) {
      await processImportChunk(c.env, msg);
    }
  } else if (!c.env.IMPORT_QUEUE && chunks.length > 0) {
    const runBg = (async () => {
      for (const msg of chunks) {
        await processImportChunk(c.env, msg);
      }
    })();
    try {
      c.executionCtx.waitUntil(runBg);
    } catch {
      await runBg;
    }
  }

  return c.json(
    {
      batchId,
      status: inline && totalChunks > 0 ? "COMPLETED" : nextStatus,
      chunksEnqueued: chunks.length,
      chunks,
    },
    200,
  );
});

importsRoutes.get("/:batchId", async (c) => {
  const session = c.get("session");
  const batchId = c.req.param("batchId");
  const db = createDb(c.env.DB);

  const [batch] = await db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, batchId),
        eq(importBatches.workspaceId, session.workspaceId),
      ),
    );

  if (!batch) {
    return c.json({ error: "Import batch not found" }, 404);
  }

  const errors = await db
    .select()
    .from(importRowErrors)
    .where(
      and(
        eq(importRowErrors.workspaceId, session.workspaceId),
        eq(importRowErrors.batchId, batchId),
      ),
    )
    .orderBy(asc(importRowErrors.rowNumber))
    .limit(100);

  return c.json({ batch, errors }, 200);
});

importsRoutes.get("/:batchId/errors.csv", async (c) => {
  const session = c.get("session");
  const batchId = c.req.param("batchId");
  const db = createDb(c.env.DB);

  const [batch] = await db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, batchId),
        eq(importBatches.workspaceId, session.workspaceId),
      ),
    );

  if (!batch) {
    return c.json({ error: "Import batch not found" }, 404);
  }

  const errKey = buildImportErrorsR2Key(session.workspaceId, batchId);
  const cachedCsvText = await getWorkspaceObjectText(c.env, errKey);
  if (cachedCsvText !== null) {
    return new Response(cachedCsvText, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${batchId}-errors.csv"`,
      },
    });
  }

  const errRows = await db
    .select()
    .from(importRowErrors)
    .where(
      and(
        eq(importRowErrors.workspaceId, session.workspaceId),
        eq(importRowErrors.batchId, batchId),
      ),
    )
    .orderBy(asc(importRowErrors.rowNumber));

  const csvText = formatErrorCsv(
    errRows.map((e) => ({
      line: e.rowNumber,
      reason: e.errorMessage,
      raw: e.rawRowJson ?? "",
    })),
  );

  return new Response(csvText, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${batchId}-errors.csv"`,
    },
  });
});

// ============================================================================
// /api/sources/*
// ============================================================================

export const sourcesRoutes = new Hono<AppEnv>();

sourcesRoutes.use("*", requireSession);

sourcesRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const sources = await db
    .select()
    .from(leadSources)
    .where(eq(leadSources.workspaceId, session.workspaceId))
    .orderBy(desc(leadSources.createdAt));

  return c.json({ sources }, 200);
});

sourcesRoutes.post("/", async (c) => {
  const session = c.get("session");
  const rawBody = await c.req.json().catch(() => null);
  const parsed = createSourceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid lead source payload", details: parsed.error.flatten() },
      400,
    );
  }

  const db = createDb(c.env.DB);
  const id = `src_${randomHex(12)}`;
  const nowIso = new Date().toISOString();
  let configJson: string | null = null;
  if (parsed.data.configJson !== undefined && parsed.data.configJson !== null) {
    try {
      const parsedConfig: unknown = JSON.parse(parsed.data.configJson);
      if (
        typeof parsedConfig !== "object" ||
        parsedConfig === null ||
        Array.isArray(parsedConfig)
      ) {
        return c.json(
          { error: "configJson must be a valid JSON object" },
          400,
        );
      }
      configJson = JSON.stringify(parsedConfig);
    } catch {
      return c.json({ error: "configJson must be valid JSON" }, 400);
    }
  } else if (parsed.data.config) {
    configJson = JSON.stringify(parsed.data.config);
  }

  const [source] = await db
    .insert(leadSources)
    .values({
      id,
      workspaceId: session.workspaceId,
      name: parsed.data.name,
      kind: parsed.data.kind,
      configJson,
      enabled: parsed.data.enabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .returning();

  return c.json({ source }, 201);
});

function buildMockApifyDataset(sourceId: string): Array<Record<string, unknown>> {
  return [
    {
      title: "Clearview Dental Studio",
      website: "https://clearviewdental.test",
      email: "frontdesk@clearviewdental.test",
      phone: "+1-512-555-0101",
      city: "Austin",
      state: "TX",
      place_id: `apify_${sourceId}_001`,
      employees: 12,
      google_rating: 4.8,
    },
    {
      title: "Barton Creek Orthodontics",
      website: "https://bartoncreekortho.test",
      email: "care@bartoncreekortho.test",
      phone: "+1-512-555-0102",
      city: "Austin",
      state: "TX",
      place_id: `apify_${sourceId}_002`,
      employees: 25,
      google_rating: 4.9,
    },
    {
      title: "Lone Star Smile Care",
      website: "https://lonestarsmile.test",
      email: "hello@lonestarsmile.test",
      phone: "+1-512-555-0103",
      city: "Austin",
      state: "TX",
      place_id: `apify_${sourceId}_003`,
      employees: 6,
      google_rating: 4.7,
    },
  ];
}

sourcesRoutes.post("/apify/:sourceId/run", async (c) => {
  const session = c.get("session");
  const sourceId = c.req.param("sourceId");
  const db = createDb(c.env.DB);

  const [source] = await db
    .select()
    .from(leadSources)
    .where(
      and(
        eq(leadSources.id, sourceId),
        eq(leadSources.workspaceId, session.workspaceId),
      ),
    );

  if (!source) {
    return c.json({ error: "Lead source not found" }, 404);
  }

  if (source.kind !== "APIFY") {
    return c.json({ error: "Lead source is not an Apify connector" }, 400);
  }

  const rawBody = await c.req.json().catch(() => ({}));
  const parsedBody = apifyRunSchema.safeParse(rawBody ?? {});
  if (!parsedBody.success) {
    return c.json(
      { error: "Invalid Apify run payload", details: parsedBody.error.flatten() },
      400,
    );
  }

  let sourceConfig: Record<string, unknown> = {};
  if (source.configJson) {
    try {
      const parsedCfg: unknown = JSON.parse(source.configJson);
      if (
        typeof parsedCfg === "object" &&
        parsedCfg !== null &&
        !Array.isArray(parsedCfg)
      ) {
        sourceConfig = parsedCfg as Record<string, unknown>;
      }
    } catch {
      return c.json({ error: "Lead source has invalid configJson" }, 400);
    }
  }
  const datasetId =
    parsedBody.data.datasetId ??
    (typeof sourceConfig.datasetId === "string"
      ? sourceConfig.datasetId
      : null);

  const runId = `run_${randomHex(12)}`;
  const startedAt = new Date().toISOString();
  const runScope = and(
    eq(sourceRuns.id, runId),
    eq(sourceRuns.workspaceId, session.workspaceId),
  );

  await db.insert(sourceRuns).values({
    id: runId,
    workspaceId: session.workspaceId,
    sourceId: source.id,
    status: "RUNNING",
    query: parsedBody.data.query ?? null,
    paramsJson: JSON.stringify(parsedBody.data),
    startedAt,
    createdAt: startedAt,
  });

  let items: Array<Record<string, unknown>>;

  if (c.env.MOCK_PROVIDERS === "true") {
    items = buildMockApifyDataset(source.id);
  } else {
    if (!c.env.APP_ENCRYPTION_KEY) {
      await db
        .update(sourceRuns)
        .set({
          status: "FAILED",
          errorMessage: "Encryption key not configured",
          completedAt: new Date().toISOString(),
        })
        .where(runScope);
      return c.json({ error: "Server encryption key is not configured" }, 500);
    }

    const apifyToken = await getWorkspaceCredential(
      db,
      session.workspaceId,
      "APIFY_TOKEN",
      c.env.APP_ENCRYPTION_KEY,
    );

    if (!apifyToken) {
      await db
        .update(sourceRuns)
        .set({
          status: "FAILED",
          errorMessage: "APIFY_TOKEN credential is not configured",
          completedAt: new Date().toISOString(),
        })
        .where(runScope);
      return c.json(
        { error: "APIFY_TOKEN credential is not configured for this workspace" },
        400,
      );
    }

    if (!datasetId) {
      await db
        .update(sourceRuns)
        .set({
          status: "FAILED",
          errorMessage: "Missing Apify datasetId",
          completedAt: new Date().toISOString(),
        })
        .where(runScope);
      return c.json(
        { error: "Missing datasetId in request or source configuration" },
        400,
      );
    }

    const url = `https://api.apify.com/v2/datasets/${encodeURIComponent(datasetId)}/items?clean=true`;
    const resp = await fetch(url, {
      headers: {
        Authorization: `Bearer ${apifyToken}`,
        Accept: "application/json",
      },
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => resp.statusText);
      await db
        .update(sourceRuns)
        .set({
          status: "FAILED",
          errorMessage: `Apify API error (${resp.status}): ${errText.slice(0, 300)}`,
          completedAt: new Date().toISOString(),
        })
        .where(runScope);
      return c.json(
        { error: `Apify dataset fetch failed with status ${resp.status}` },
        502,
      );
    }

    const json = await resp.json().catch(() => null);
    if (!Array.isArray(json)) {
      await db
        .update(sourceRuns)
        .set({
          status: "FAILED",
          errorMessage: "Apify dataset response was not a JSON array",
          completedAt: new Date().toISOString(),
        })
        .where(runScope);
      return c.json({ error: "Apify dataset response was not an array" }, 502);
    }

    items = json.filter(
      (item): item is Record<string, unknown> =>
        typeof item === "object" && item !== null && !Array.isArray(item),
    );
  }

  const serialized = JSON.stringify(items);
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > MAX_IMPORT_BYTES) {
    await db
      .update(sourceRuns)
      .set({
        status: "FAILED",
        errorMessage: "Apify dataset exceeds 10 MB limit",
        completedAt: new Date().toISOString(),
      })
      .where(runScope);
    return c.json({ error: "Apify dataset exceeds maximum size of 10 MB" }, 413);
  }
  if (items.length > MAX_IMPORT_ROWS) {
    await db
      .update(sourceRuns)
      .set({
        status: "FAILED",
        errorMessage: `Apify dataset exceeds ${MAX_IMPORT_ROWS} row limit`,
        completedAt: new Date().toISOString(),
      })
      .where(runScope);
    return c.json(
      { error: `Apify dataset exceeds maximum limit of ${MAX_IMPORT_ROWS} rows` },
      400,
    );
  }

  const batchId = `imp_${randomHex(12)}`;
  const r2Key = buildImportR2Key(session.workspaceId, batchId);

  await putWorkspaceObject(c.env, r2Key, serialized, {
    customMetadata: {
      workspaceId: session.workspaceId,
      batchId,
      format: "json",
      sourceId: source.id,
      sourceRunId: runId,
    },
  });

  const headers = Array.from(
    new Set(items.flatMap((item) => Object.keys(item))),
  );
  const mapping = suggestFieldMapping(headers);
  const totalChunks =
    items.length === 0 ? 0 : Math.ceil(items.length / IMPORT_CHUNK_SIZE);

  const storedConfig: StoredImportConfig = {
    format: "json",
    mapping,
    targetCountry: parsedBody.data.targetCountry ?? null,
    sourceId: source.id,
    sourceRunId: runId,
    totalChunks,
    parseErrorCount: 0,
    completedChunks: {},
  };

  await db.insert(importBatches).values({
    id: batchId,
    workspaceId: session.workspaceId,
    uploadedByUserId: session.userId,
    fileName: `apify-${source.id}-${runId}.json`,
    r2Key,
    status: totalChunks === 0 ? "COMPLETED" : "QUEUED",
    totalRows: items.length,
    processedRows: 0,
    createdCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    columnMappingJson: JSON.stringify(storedConfig),
    completedAt: totalChunks === 0 ? new Date().toISOString() : null,
  });

  const chunks: ImportChunkMessage[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const msg: ImportChunkMessage = {
      workspaceId: session.workspaceId,
      batchId,
      chunkIndex: i,
      startRow: i * IMPORT_CHUNK_SIZE,
      endRow: Math.min((i + 1) * IMPORT_CHUNK_SIZE, items.length),
    };
    chunks.push(msg);
    if (c.env.IMPORT_QUEUE) {
      await c.env.IMPORT_QUEUE.send(msg);
    }
  }

  const inlineParam = c.req.query("inline");
  const shouldRunInline =
    inlineParam === "true" ||
    (inlineParam !== "false" && c.env.MOCK_PROVIDERS === "true");

  let createdCount = 0;
  let duplicateCount = 0;

  if (shouldRunInline) {
    for (const msg of chunks) {
      const stats = await processImportChunk(c.env, msg);
      createdCount += stats.imported;
      duplicateCount += stats.duplicates;
    }
  } else if (!c.env.IMPORT_QUEUE && chunks.length > 0) {
    const runBg = (async () => {
      for (const msg of chunks) {
        await processImportChunk(c.env, msg);
      }
    })();
    try {
      c.executionCtx.waitUntil(runBg);
    } catch {
      await runBg;
    }
  }

  const nowIso = new Date().toISOString();
  const isCompletedNow = shouldRunInline || totalChunks === 0;
  const [updatedRun] = await db
    .update(sourceRuns)
    .set({
      status: isCompletedNow ? "COMPLETED" : "QUEUED",
      discoveredCount: items.length,
      createdCount,
      duplicateCount,
      completedAt: isCompletedNow ? nowIso : null,
    })
    .where(runScope)
    .returning();

  await db
    .update(leadSources)
    .set({ lastRunAt: nowIso, updatedAt: nowIso })
    .where(
      and(
        eq(leadSources.id, source.id),
        eq(leadSources.workspaceId, session.workspaceId),
      ),
    );

  return c.json(
    {
      run: updatedRun,
      batchId,
      discoveredCount: items.length,
      createdCount,
      duplicateCount,
      chunks,
    },
    200,
  );
});

// ============================================================================
// /api/ingest/leads/:workspaceId (Public HMAC-SHA256 verified webhook ingest)
// ============================================================================

export const ingestRoutes = new Hono<{ Bindings: Env }>();

ingestRoutes.post("/leads/:workspaceId", async (c) => {
  const workspaceId = c.req.param("workspaceId");
  const signatureHeader = c.req.header("x-outliaz-signature")?.trim();
  if (!signatureHeader) {
    return c.json({ error: "Missing x-outliaz-signature header" }, 401);
  }

  const rawBody = await c.req.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_IMPORT_BYTES) {
    return c.json({ error: "Payload exceeds maximum size of 10 MB" }, 413);
  }

  if (!c.env.APP_ENCRYPTION_KEY) {
    return c.json({ error: "Webhook verification unavailable" }, 401);
  }

  const db = createDb(c.env.DB);
  const [ws] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));

  if (!ws) {
    return c.json({ error: "Invalid signature" }, 401);
  }

  const secret = await getWorkspaceCredential(
    db,
    workspaceId,
    "WEBHOOK_INGEST_SECRET",
    c.env.APP_ENCRYPTION_KEY,
  );

  if (!secret) {
    return c.json({ error: "Invalid signature" }, 401);
  }

  const providedHex = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice("sha256=".length)
    : signatureHeader;
  const expectedHex = await computeHmacSha256Hex(secret, rawBody);

  if (!timingSafeEqualHex(providedHex, expectedHex)) {
    log("warn", "ingest.leads.invalid_signature", { workspaceId });
    return c.json({ error: "Invalid signature" }, 401);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  let rawLeadsArray: unknown[];
  let explicitMapping: Record<string, string> | undefined;
  let sourceId: string | null = null;
  let targetCountry: string | null = null;

  if (Array.isArray(parsedJson)) {
    rawLeadsArray = parsedJson;
  } else if (typeof parsedJson === "object" && parsedJson !== null) {
    const obj = parsedJson as Record<string, unknown>;
    if (Array.isArray(obj.leads)) {
      rawLeadsArray = obj.leads;
      if (obj.mapping !== undefined && obj.mapping !== null) {
        const parsedMapping = mappingRecordSchema.safeParse(obj.mapping);
        if (!parsedMapping.success) {
          return c.json(
            {
              error: "Invalid mapping payload",
              details: parsedMapping.error.flatten(),
            },
            400,
          );
        }
        explicitMapping = parsedMapping.data;
      }
      if (typeof obj.sourceId === "string" && obj.sourceId.trim()) {
        sourceId = obj.sourceId.trim();
      }
      if (typeof obj.targetCountry === "string" && obj.targetCountry.trim()) {
        targetCountry = obj.targetCountry.trim();
      }
    } else {
      rawLeadsArray = [obj];
    }
  } else {
    return c.json({ error: "Expected a lead object or leads array" }, 400);
  }

  if (rawLeadsArray.length > MAX_IMPORT_ROWS) {
    return c.json(
      { error: `Payload exceeds maximum limit of ${MAX_IMPORT_ROWS} leads` },
      400,
    );
  }

  if (sourceId) {
    const [validSource] = await db
      .select({ id: leadSources.id })
      .from(leadSources)
      .where(
        and(
          eq(leadSources.id, sourceId),
          eq(leadSources.workspaceId, workspaceId),
        ),
      );
    if (!validSource) {
      return c.json({ error: "Invalid sourceId for workspace" }, 400);
    }
  }

  const sets = await loadWorkspaceIngestSets(db, workspaceId);
  const ctx = {
    db,
    workspaceId,
    suppressedEmails: sets.suppressedEmails,
    existingEmails: sets.existingEmails,
    existingPlaceIds: sets.existingPlaceIds,
    sourceId,
    targetCountry,
  };

  let imported = 0;
  let duplicates = 0;
  let skipped = 0;
  let invalid = 0;
  const prospectIds: string[] = [];
  const errors: Array<{ index: number; reason: string }> = [];

  for (let i = 0; i < rawLeadsArray.length; i++) {
    const item = rawLeadsArray[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid += 1;
      errors.push({ index: i, reason: "Expected a lead object" });
      continue;
    }
    const res = await ingestSingleLead(
      ctx,
      item as Record<string, unknown>,
      explicitMapping,
    );
    if (res.outcome === "imported") {
      imported += 1;
      prospectIds.push(res.prospectId);
    } else if (res.outcome === "duplicate") {
      duplicates += 1;
    } else if (res.outcome === "skipped") {
      skipped += 1;
    } else if (res.outcome === "invalid") {
      invalid += 1;
      errors.push({ index: i, reason: res.reason });
    }
  }

  return c.json(
    {
      imported,
      duplicates,
      skipped,
      invalid,
      prospectIds,
      errors,
    },
    200,
  );
});
