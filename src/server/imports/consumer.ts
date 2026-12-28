import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  importBatches,
  importRowErrors,
  prospectOpportunities,
  prospects,
  sourceRuns,
  suppressions,
} from "../../db/schema";
import { deriveCompanySize } from "../../shared/gates";
import { normalizeEmail } from "../auth/service";
import { randomHex, sha256Hex } from "../crypto/vault";
import { type Env, log } from "../env";
import { getWorkspaceObjectText, putWorkspaceObject } from "../storage/files";
import {
  formatErrorCsv,
  type ImportFormat,
  parseImportFile,
  suggestFieldMapping,
} from "./parser";

export interface ImportChunkMessage {
  workspaceId: string;
  batchId: string;
  chunkIndex: number;
  startRow: number;
  endRow: number;
}

export interface ChunkProcessResult {
  imported: number;
  duplicates: number;
  invalid: number;
  skipped: number;
}

export interface StoredChunkStats extends ChunkProcessResult {
  processed: number;
}

export interface StoredImportConfig {
  format: ImportFormat;
  mapping: Record<string, string>;
  targetCountry?: string | null;
  sourceId?: string | null;
  sourceRunId?: string | null;
  totalChunks?: number;
  parseErrorCount?: number;
  completedChunks?: Record<string, StoredChunkStats>;
}

const EMAIL_BASIC_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ISO2_REGEX = /^[A-Za-z]{2}$/;
const ID_PRELOAD_BATCH_SIZE = 50;
const PROSPECT_INSERT_BATCH_SIZE = 20;
const OPP_INSERT_BATCH_SIZE = 25;
const ERROR_INSERT_BATCH_SIZE = 15;
const MAX_CAS_ATTEMPTS = 12;

export function normalizeDomain(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split(/[/?#]/)[0] ?? "";
  cleaned = cleaned.replace(/:\d+$/, "");
  cleaned = cleaned.replace(/^www\./, "");
  return cleaned || null;
}

function asNonEmptyString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

function parseEmployeeCountInt(
  raw: number | string | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
  }
  const trimmed = raw.trim().replace(/,/g, "");
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return null;
}

export interface IngestContext {
  db: DrizzleD1;
  workspaceId: string;
  suppressedEmails: Set<string>;
  existingEmails: Set<string>;
  existingPlaceIds: Set<string>;
  existingProspectIds?: Set<string>;
  sourceId?: string | null;
  sourceRunId?: string | null;
  targetCountry?: string | null;
}

export type IngestRowOutcome =
  | { outcome: "imported"; prospectId: string }
  | { outcome: "already_imported"; prospectId: string }
  | { outcome: "duplicate"; reason: string }
  | { outcome: "skipped"; reason: string }
  | { outcome: "invalid"; reason: string };

type ProspectInsertRow = typeof prospects.$inferInsert;

type PreparedLeadOutcome =
  | { outcome: "ready"; row: ProspectInsertRow }
  | { outcome: "already_imported"; prospectId: string }
  | { outcome: "duplicate"; reason: string }
  | { outcome: "skipped"; reason: string }
  | { outcome: "invalid"; reason: string };

export async function loadWorkspaceIngestSets(
  db: DrizzleD1,
  workspaceId: string,
): Promise<{
  suppressedEmails: Set<string>;
  existingEmails: Set<string>;
  existingPlaceIds: Set<string>;
}> {
  const [supRows, existingRows] = await Promise.all([
    db
      .select({ emailNormalized: suppressions.emailNormalized })
      .from(suppressions)
      .where(eq(suppressions.workspaceId, workspaceId)),
    db
      .select({
        contactEmailNormalized: prospects.contactEmailNormalized,
        externalPlaceId: prospects.externalPlaceId,
      })
      .from(prospects)
      .where(
        and(eq(prospects.workspaceId, workspaceId), isNull(prospects.deletedAt)),
      ),
  ]);

  const suppressedEmails = new Set<string>();
  for (const s of supRows) {
    if (s.emailNormalized) suppressedEmails.add(s.emailNormalized);
  }

  const existingEmails = new Set<string>();
  const existingPlaceIds = new Set<string>();
  for (const p of existingRows) {
    if (p.contactEmailNormalized) existingEmails.add(p.contactEmailNormalized);
    if (p.externalPlaceId) existingPlaceIds.add(p.externalPlaceId);
  }

  return { suppressedEmails, existingEmails, existingPlaceIds };
}

async function preloadExistingProspectIds(
  db: DrizzleD1,
  workspaceId: string,
  ids: string[],
): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += ID_PRELOAD_BATCH_SIZE) {
    const batch = ids.slice(i, i + ID_PRELOAD_BATCH_SIZE);
    if (batch.length === 0) continue;
    const rows = await db
      .select({ id: prospects.id })
      .from(prospects)
      .where(
        and(eq(prospects.workspaceId, workspaceId), inArray(prospects.id, batch)),
      );
    for (const r of rows) {
      found.add(r.id);
    }
  }
  return found;
}

function prepareLeadForInsert(
  ctx: IngestContext,
  rawData: Record<string, unknown>,
  mapping?: Record<string, string>,
  deterministicProspectId?: string,
): PreparedLeadOutcome {
  const effectiveMapping =
    mapping && Object.keys(mapping).length > 0
      ? mapping
      : suggestFieldMapping(Object.keys(rawData));

  const canonical: Record<string, unknown> = {};
  const unmatched: Record<string, unknown> = {};

  for (const [sourceKey, value] of Object.entries(rawData)) {
    const target = effectiveMapping[sourceKey];
    if (target === "ignore") {
      continue;
    }
    if (target) {
      if (canonical[target] === undefined || canonical[target] === "") {
        canonical[target] = value;
      }
    } else if (value !== undefined && value !== null && value !== "") {
      unmatched[sourceKey] = value;
    }
  }

  const businessName = asNonEmptyString(canonical.businessName);
  if (!businessName) {
    return {
      outcome: "invalid",
      reason: "Missing required field: businessName",
    };
  }

  const rawEmail = asNonEmptyString(canonical.contactEmail);
  let contactEmail: string | null = null;
  let contactEmailNormalized: string | null = null;
  if (rawEmail) {
    if (!EMAIL_BASIC_REGEX.test(rawEmail)) {
      return {
        outcome: "invalid",
        reason: `Invalid email address: ${rawEmail}`,
      };
    }
    contactEmail = rawEmail;
    contactEmailNormalized = normalizeEmail(rawEmail);
  }

  const website = asNonEmptyString(canonical.website);
  const domainNormalized = normalizeDomain(website);
  const contactPhone = asNonEmptyString(canonical.contactPhone);
  const contactName = asNonEmptyString(canonical.contactName);
  const city = asNonEmptyString(canonical.city);
  const region = asNonEmptyString(canonical.region);
  const market = asNonEmptyString(canonical.market);
  const externalPlaceId = asNonEmptyString(canonical.externalPlaceId);

  const rawCountry = asNonEmptyString(canonical.countryCode);
  let countryCode: string | null = null;
  if (rawCountry) {
    if (ISO2_REGEX.test(rawCountry)) {
      countryCode = rawCountry.toUpperCase();
    } else {
      unmatched._rawCountry = rawCountry;
    }
  } else if (ctx.targetCountry && ISO2_REGEX.test(ctx.targetCountry.trim())) {
    countryCode = ctx.targetCountry.trim().toUpperCase();
  }

  const rawEmployees =
    typeof canonical.employeeCount === "number"
      ? canonical.employeeCount
      : asNonEmptyString(canonical.employeeCount);
  const employeeCount = parseEmployeeCountInt(rawEmployees);
  const companySize = deriveCompanySize(rawEmployees);

  // Check preloaded deterministic prospect IDs for partial-chunk retry idempotency
  if (deterministicProspectId && ctx.existingProspectIds?.has(deterministicProspectId)) {
    return { outcome: "already_imported", prospectId: deterministicProspectId };
  }

  // Skip suppressed emails
  if (contactEmailNormalized && ctx.suppressedEmails.has(contactEmailNormalized)) {
    return {
      outcome: "skipped",
      reason: "Contact email is on the workspace suppression list",
    };
  }

  // Hard workspace-scoped dedupe on email and externalPlaceId
  if (contactEmailNormalized && ctx.existingEmails.has(contactEmailNormalized)) {
    return {
      outcome: "duplicate",
      reason: "Duplicate contact email in workspace",
    };
  }
  if (externalPlaceId && ctx.existingPlaceIds.has(externalPlaceId)) {
    return {
      outcome: "duplicate",
      reason: "Duplicate externalPlaceId in workspace",
    };
  }

  const prospectId = deterministicProspectId ?? `prs_${randomHex(12)}`;
  const nowIso = new Date().toISOString();
  const sourceMetadataJson =
    Object.keys(unmatched).length > 0 ? JSON.stringify(unmatched) : null;

  if (contactEmailNormalized) ctx.existingEmails.add(contactEmailNormalized);
  if (externalPlaceId) ctx.existingPlaceIds.add(externalPlaceId);

  return {
    outcome: "ready",
    row: {
      id: prospectId,
      workspaceId: ctx.workspaceId,
      businessName,
      website,
      domainNormalized,
      companySize,
      employeeCount,
      city,
      region,
      countryCode,
      market,
      fit: "UNKNOWN",
      priority: "MEDIUM",
      stage: "NEW",
      contactability: "OK",
      contactName,
      contactEmail,
      contactEmailNormalized,
      contactPhone,
      contactQuality: "UNKNOWN",
      sourceId: ctx.sourceId ?? null,
      sourceRunId: ctx.sourceRunId ?? null,
      externalPlaceId,
      researchNote: null,
      sourceMetadataJson,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE");
}

export async function ingestSingleLead(
  ctx: IngestContext,
  rawData: Record<string, unknown>,
  mapping?: Record<string, string>,
  deterministicProspectId?: string,
): Promise<IngestRowOutcome> {
  if (deterministicProspectId && !ctx.existingProspectIds) {
    const [already] = await ctx.db
      .select({ id: prospects.id })
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, ctx.workspaceId),
          eq(prospects.id, deterministicProspectId),
        ),
      );
    if (already) {
      return { outcome: "already_imported", prospectId: already.id };
    }
  }

  const prepared = prepareLeadForInsert(
    ctx,
    rawData,
    mapping,
    deterministicProspectId,
  );
  if (prepared.outcome !== "ready") {
    return prepared;
  }

  try {
    await ctx.db.insert(prospects).values(prepared.row);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return { outcome: "duplicate", reason: "Duplicate prospect in workspace" };
    }
    throw err;
  }

  await ctx.db
    .insert(prospectOpportunities)
    .values({
      workspaceId: ctx.workspaceId,
      prospectId: prepared.row.id,
      opportunitySlug: "UNKNOWN",
    })
    .onConflictDoNothing();

  return { outcome: "imported", prospectId: prepared.row.id };
}

export async function insertRowErrorsBatched(
  db: DrizzleD1,
  rows: Array<typeof importRowErrors.$inferInsert>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += ERROR_INSERT_BATCH_SIZE) {
    const chunk = rows.slice(i, i + ERROR_INSERT_BATCH_SIZE);
    if (chunk.length === 0) continue;
    await db.insert(importRowErrors).values(chunk).onConflictDoNothing();
  }
}

export function buildImportR2Key(workspaceId: string, batchId: string): string {
  return `workspaces/${workspaceId}/imports/${batchId}`;
}

export function buildImportErrorsR2Key(
  workspaceId: string,
  batchId: string,
): string {
  return `workspaces/${workspaceId}/imports/${batchId}-errors.csv`;
}

export async function processImportChunk(
  env: Env,
  msg: ImportChunkMessage,
): Promise<ChunkProcessResult> {
  const db = createDb(env.DB);

  const [batch] = await db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, msg.batchId),
        eq(importBatches.workspaceId, msg.workspaceId),
      ),
    );

  if (!batch) {
    log("warn", "import.chunk.batch_not_found", {
      workspaceId: msg.workspaceId,
      batchId: msg.batchId,
      chunkIndex: msg.chunkIndex,
    });
    return { imported: 0, duplicates: 0, invalid: 0, skipped: 0 };
  }

  const config: StoredImportConfig = batch.columnMappingJson
    ? (JSON.parse(batch.columnMappingJson) as StoredImportConfig)
    : { format: "csv", mapping: {}, completedChunks: {} };

  const completedChunks = config.completedChunks ?? {};
  const chunkKey = String(msg.chunkIndex);

  // Strict chunk-level idempotency: if this chunk already completed, do not re-process or double-count
  if (completedChunks[chunkKey]) {
    log("info", "import.chunk.already_completed", {
      workspaceId: msg.workspaceId,
      batchId: msg.batchId,
      chunkIndex: msg.chunkIndex,
    });
    return { imported: 0, duplicates: 0, invalid: 0, skipped: 0 };
  }

  const rawText = await getWorkspaceObjectText(env, batch.r2Key);
  if (rawText === null) {
    throw new Error(`Import file missing in R2: ${batch.r2Key}`);
  }
  const parsed = parseImportFile(rawText, config.format ?? "csv");
  const slice = parsed.rows.slice(msg.startRow, msg.endRow);

  // Precompute deterministic IDs and preload existing IDs in bulk (<= 50 params/query)
  const deterministicIds = await Promise.all(
    slice.map(async (row) => {
      const detHash = await sha256Hex(
        `${msg.workspaceId}:${msg.batchId}:${row.line}`,
      );
      return {
        prospectId: `prs_${detHash.slice(0, 24)}`,
        errorId: `ierr_${detHash.slice(0, 24)}`,
      };
    }),
  );

  const [sets, existingProspectIds] = await Promise.all([
    loadWorkspaceIngestSets(db, msg.workspaceId),
    preloadExistingProspectIds(
      db,
      msg.workspaceId,
      deterministicIds.map((d) => d.prospectId),
    ),
  ]);

  const ctx: IngestContext = {
    db,
    workspaceId: msg.workspaceId,
    suppressedEmails: sets.suppressedEmails,
    existingEmails: sets.existingEmails,
    existingPlaceIds: sets.existingPlaceIds,
    existingProspectIds,
    sourceId: config.sourceId ?? null,
    sourceRunId: config.sourceRunId ?? null,
    targetCountry: config.targetCountry ?? null,
  };

  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  let skipped = 0;

  const prospectsToInsert: ProspectInsertRow[] = [];
  const errorsToInsert: Array<typeof importRowErrors.$inferInsert> = [];

  for (let i = 0; i < slice.length; i++) {
    const row = slice[i];
    const det = deterministicIds[i];

    const result = prepareLeadForInsert(
      ctx,
      row.data,
      config.mapping,
      det.prospectId,
    );

    if (result.outcome === "ready") {
      prospectsToInsert.push(result.row);
    } else if (result.outcome === "already_imported") {
      imported += 1;
    } else if (result.outcome === "duplicate") {
      duplicates += 1;
    } else if (result.outcome === "skipped") {
      skipped += 1;
    } else {
      invalid += 1;
      errorsToInsert.push({
        id: det.errorId,
        workspaceId: msg.workspaceId,
        batchId: msg.batchId,
        rowNumber: row.line,
        rawRowJson: JSON.stringify(row.data),
        errorMessage: result.reason,
      });
    }
  }

  // Batch-insert prospects using db.batch (1 row per statement keeps params well under D1's 100-param limit)
  // with individual fallback on UNIQUE conflict so partial chunks never fail.
  const insertedProspectIds: string[] = [];
  for (let i = 0; i < prospectsToInsert.length; i += PROSPECT_INSERT_BATCH_SIZE) {
    const subBatch = prospectsToInsert.slice(i, i + PROSPECT_INSERT_BATCH_SIZE);
    if (subBatch.length === 0) continue;

    try {
      const statements = subBatch.map((row) => db.insert(prospects).values(row));
      await db.batch(
        statements as [
          (typeof statements)[number],
          ...(typeof statements)[number][],
        ],
      );
      for (const row of subBatch) {
        insertedProspectIds.push(row.id);
        imported += 1;
      }
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err;
      }
      for (const row of subBatch) {
        try {
          await db.insert(prospects).values(row);
          insertedProspectIds.push(row.id);
          imported += 1;
        } catch (innerErr) {
          if (isUniqueConstraintError(innerErr)) {
            duplicates += 1;
          } else {
            throw innerErr;
          }
        }
      }
    }
  }

  // Batch-insert default UNKNOWN opportunity rows (3 params/row * 25 = 75 params)
  for (let i = 0; i < insertedProspectIds.length; i += OPP_INSERT_BATCH_SIZE) {
    const oppSlice = insertedProspectIds.slice(i, i + OPP_INSERT_BATCH_SIZE);
    if (oppSlice.length === 0) continue;
    await db
      .insert(prospectOpportunities)
      .values(
        oppSlice.map((prospectId) => ({
          workspaceId: msg.workspaceId,
          prospectId,
          opportunitySlug: "UNKNOWN",
        })),
      )
      .onConflictDoNothing();
  }

  // Batch-insert row errors (6 params/row * 15 = 90 params)
  await insertRowErrorsBatched(db, errorsToInsert);

  // Optimistic compare-and-swap (CAS) loop to prevent lost updates across concurrent chunks
  const chunkStats: StoredChunkStats = {
    processed: slice.length,
    imported,
    duplicates,
    invalid,
    skipped,
  };

  let isDone = false;
  let finalTotalImported = 0;
  let finalTotalDuplicates = 0;
  let finalSourceRunId: string | null = null;
  let finalNowIso = new Date().toISOString();
  let casSucceeded = false;

  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const [latestBatch] = await db
      .select({
        totalRows: importBatches.totalRows,
        columnMappingJson: importBatches.columnMappingJson,
      })
      .from(importBatches)
      .where(
        and(
          eq(importBatches.id, msg.batchId),
          eq(importBatches.workspaceId, msg.workspaceId),
        ),
      );

    if (!latestBatch) {
      return { imported: 0, duplicates: 0, invalid: 0, skipped: 0 };
    }

    const prevJson = latestBatch.columnMappingJson;
    const latestConfig: StoredImportConfig = prevJson
      ? (JSON.parse(prevJson) as StoredImportConfig)
      : config;

    if (latestConfig.completedChunks?.[chunkKey]) {
      return { imported: 0, duplicates: 0, invalid: 0, skipped: 0 };
    }

    const mergedCompleted: Record<string, StoredChunkStats> = {
      ...(latestConfig.completedChunks ?? {}),
      [chunkKey]: chunkStats,
    };

    let totalProcessed = 0;
    let totalImported = 0;
    let totalDuplicates = 0;
    let totalInvalid = latestConfig.parseErrorCount ?? 0;

    for (const stats of Object.values(mergedCompleted)) {
      totalProcessed += stats.processed;
      totalImported += stats.imported;
      totalDuplicates += stats.duplicates;
      totalInvalid += stats.invalid;
    }

    const totalChunks = latestConfig.totalChunks ?? 1;
    const doneNow =
      Object.keys(mergedCompleted).length >= totalChunks ||
      totalProcessed >= latestBatch.totalRows;
    const nowIso = new Date().toISOString();
    const nextJson = JSON.stringify({
      ...latestConfig,
      completedChunks: mergedCompleted,
    });

    const casCondition =
      prevJson === null
        ? isNull(importBatches.columnMappingJson)
        : eq(importBatches.columnMappingJson, prevJson);

    const updated = await db
      .update(importBatches)
      .set({
        status: doneNow ? "COMPLETED" : "PROCESSING",
        processedRows: totalProcessed,
        createdCount: totalImported,
        duplicateCount: totalDuplicates,
        errorCount: totalInvalid,
        columnMappingJson: nextJson,
        completedAt: doneNow ? nowIso : null,
      })
      .where(
        and(
          eq(importBatches.id, msg.batchId),
          eq(importBatches.workspaceId, msg.workspaceId),
          casCondition,
        ),
      )
      .returning({ id: importBatches.id });

    if (updated.length > 0) {
      casSucceeded = true;
      isDone = doneNow;
      finalTotalImported = totalImported;
      finalTotalDuplicates = totalDuplicates;
      finalSourceRunId = latestConfig.sourceRunId ?? null;
      finalNowIso = nowIso;
      break;
    }
  }

  if (!casSucceeded) {
    throw new Error(
      `Failed to commit chunk ${msg.chunkIndex} for batch ${msg.batchId} after ${MAX_CAS_ATTEMPTS} CAS attempts`,
    );
  }

  if (isDone) {
    if (finalSourceRunId) {
      await db
        .update(sourceRuns)
        .set({
          status: "COMPLETED",
          createdCount: finalTotalImported,
          duplicateCount: finalTotalDuplicates,
          completedAt: finalNowIso,
        })
        .where(
          and(
            eq(sourceRuns.id, finalSourceRunId),
            eq(sourceRuns.workspaceId, msg.workspaceId),
          ),
        );
    }

    const errRows = await db
      .select()
      .from(importRowErrors)
      .where(
        and(
          eq(importRowErrors.workspaceId, msg.workspaceId),
          eq(importRowErrors.batchId, msg.batchId),
        ),
      )
      .orderBy(asc(importRowErrors.rowNumber));

    if (errRows.length > 0) {
      const errorCsv = formatErrorCsv(
        errRows.map((e) => ({
          line: e.rowNumber,
          reason: e.errorMessage,
          raw: e.rawRowJson ?? "",
        })),
      );
      await putWorkspaceObject(
        env,
        buildImportErrorsR2Key(msg.workspaceId, msg.batchId),
        errorCsv,
        {
          httpMetadata: { contentType: "text/csv; charset=utf-8" },
          customMetadata: {
            workspaceId: msg.workspaceId,
            batchId: msg.batchId,
          },
        },
      );
    }
  }

  return { imported, duplicates, invalid, skipped };
}

export async function handleImportQueueBatch(
  batch: MessageBatch<ImportChunkMessage>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processImportChunk(env, message.body);
      message.ack();
    } catch (err) {
      log("error", "queue.import.chunk_failed", {
        batchId: message.body?.batchId,
        chunkIndex: message.body?.chunkIndex,
        error: err instanceof Error ? err.message : String(err),
      });
      message.retry();
    }
  }
}
