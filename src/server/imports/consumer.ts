import { and, asc, eq, isNull } from "drizzle-orm";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  importBatches,
  importRowErrors,
  prospectOpportunities,
  prospects,
  suppressions,
} from "../../db/schema";
import { deriveCompanySize } from "../../shared/gates";
import { normalizeEmail } from "../auth/service";
import { randomHex, sha256Hex } from "../crypto/vault";
import { type Env, log } from "../env";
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

export async function ingestSingleLead(
  ctx: IngestContext,
  rawData: Record<string, unknown>,
  mapping?: Record<string, string>,
  deterministicProspectId?: string,
): Promise<IngestRowOutcome> {
  const effectiveMapping =
    mapping && Object.keys(mapping).length > 0
      ? mapping
      : suggestFieldMapping(Object.keys(rawData));

  const canonical: Record<string, unknown> = {};
  const unmatched: Record<string, unknown> = {};

  for (const [sourceKey, value] of Object.entries(rawData)) {
    const target = effectiveMapping[sourceKey];
    if (target && target !== "ignore") {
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

  // If deterministic ID is provided (batch import), check if this exact row was already imported
  if (deterministicProspectId) {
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

  try {
    await ctx.db.insert(prospects).values({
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
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("UNIQUE") || msg.includes("constraint")) {
      return { outcome: "duplicate", reason: "Duplicate prospect in workspace" };
    }
    throw err;
  }

  await ctx.db
    .insert(prospectOpportunities)
    .values({
      workspaceId: ctx.workspaceId,
      prospectId,
      opportunitySlug: "UNKNOWN",
    })
    .onConflictDoNothing();

  if (contactEmailNormalized) ctx.existingEmails.add(contactEmailNormalized);
  if (externalPlaceId) ctx.existingPlaceIds.add(externalPlaceId);

  return { outcome: "imported", prospectId };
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

  const r2Obj = await env.FILES.get(batch.r2Key);
  if (!r2Obj) {
    throw new Error(`Import file missing in R2: ${batch.r2Key}`);
  }

  const rawText = await r2Obj.text();
  const parsed = parseImportFile(rawText, config.format ?? "csv");
  const slice = parsed.rows.slice(msg.startRow, msg.endRow);

  const sets = await loadWorkspaceIngestSets(db, msg.workspaceId);
  const ctx: IngestContext = {
    db,
    workspaceId: msg.workspaceId,
    suppressedEmails: sets.suppressedEmails,
    existingEmails: sets.existingEmails,
    existingPlaceIds: sets.existingPlaceIds,
    sourceId: config.sourceId ?? null,
    sourceRunId: config.sourceRunId ?? null,
    targetCountry: config.targetCountry ?? null,
  };

  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  let skipped = 0;

  for (const row of slice) {
    const detHash = await sha256Hex(
      `${msg.workspaceId}:${msg.batchId}:${row.line}`,
    );
    const deterministicProspectId = `prs_${detHash.slice(0, 24)}`;

    const result = await ingestSingleLead(
      ctx,
      row.data,
      config.mapping,
      deterministicProspectId,
    );

    if (result.outcome === "imported" || result.outcome === "already_imported") {
      imported += 1;
    } else if (result.outcome === "duplicate") {
      duplicates += 1;
    } else if (result.outcome === "skipped") {
      skipped += 1;
    } else {
      invalid += 1;
      const errId = `ierr_${detHash.slice(0, 24)}`;
      await db
        .insert(importRowErrors)
        .values({
          id: errId,
          workspaceId: msg.workspaceId,
          batchId: msg.batchId,
          rowNumber: row.line,
          rawRowJson: JSON.stringify(row.data),
          errorMessage: result.reason,
        })
        .onConflictDoNothing();
    }
  }

  // Re-read latest batch config before writing completed chunk stats to avoid clobbering concurrent chunks
  const [latestBatch] = await db
    .select()
    .from(importBatches)
    .where(
      and(
        eq(importBatches.id, msg.batchId),
        eq(importBatches.workspaceId, msg.workspaceId),
      ),
    );

  const latestConfig: StoredImportConfig = latestBatch?.columnMappingJson
    ? (JSON.parse(latestBatch.columnMappingJson) as StoredImportConfig)
    : config;
  const mergedCompleted = {
    ...(latestConfig.completedChunks ?? {}),
    [chunkKey]: {
      processed: slice.length,
      imported,
      duplicates,
      invalid,
      skipped,
    },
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
  const isDone =
    Object.keys(mergedCompleted).length >= totalChunks ||
    totalProcessed >= batch.totalRows;
  const nowIso = new Date().toISOString();

  await db
    .update(importBatches)
    .set({
      status: isDone ? "COMPLETED" : "PROCESSING",
      processedRows: totalProcessed,
      createdCount: totalImported,
      duplicateCount: totalDuplicates,
      errorCount: totalInvalid,
      columnMappingJson: JSON.stringify({
        ...latestConfig,
        completedChunks: mergedCompleted,
      }),
      completedAt: isDone ? nowIso : null,
    })
    .where(
      and(
        eq(importBatches.id, msg.batchId),
        eq(importBatches.workspaceId, msg.workspaceId),
      ),
    );

  if (isDone) {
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
      await env.FILES.put(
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
