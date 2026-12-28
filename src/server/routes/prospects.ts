import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { createDb, type DrizzleD1 } from "../../db/client";
import {
  auditLogs,
  businessTypes,
  enrollments,
  prospectEvents,
  prospectOpportunities,
  prospectServices,
  prospects,
  suppressions,
  users,
  workspaceMembers,
} from "../../db/schema";
import {
  deriveCompanySize,
  evaluateEnrollmentGate,
  evaluateQualificationGate,
  evaluateResearchGate,
  type GateResult,
  suggestServicesForOpportunities,
  validateOpportunitiesForStage,
  validateStageTransition,
} from "../../shared/gates";
import {
  pipelineStageSchema,
  prospectCreateSchema,
  prospectUpdateSchema,
  stageTransitionSchema,
} from "../../shared/schemas";
import {
  type CompanySize,
  type ContactQuality,
  type Contactability,
  type FitLevel,
  type OpportunitySlug,
  type PipelineStage,
  type PotentialServiceSlug,
  type PriorityLevel,
  STAGES,
} from "../../shared/taxonomy";
import { normalizeEmail } from "../auth/service";
import { randomHex } from "../crypto/vault";
import { type AppEnv, requireSession } from "../middleware/session";
import { stopActiveEnrollmentsForProspect } from "../services/enrollments-stop";

function normalizeDomain(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^https?:\/\//, "");
  cleaned = cleaned.split(/[/?#]/)[0] ?? "";
  cleaned = cleaned.replace(/:\d+$/, "");
  cleaned = cleaned.replace(/^www\./, "");
  return cleaned || null;
}

function parseEmployeeCountInt(
  raw: number | string | null | undefined,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10);
  }
  return null;
}

/**
 * Normalizes incoming payload aliases to match canonical shared schemas
 * (accepting both DB-style names like businessName/website/industrySlug/services/employeeCount/researchNote
 * and shared-schema names like companyName/websiteUrl/industry/potentialServices/employeeCountRaw/notes).
 */
function normalizeProspectPayload(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...raw };
  if (out.companyName === undefined && out.businessName !== undefined) {
    out.companyName = out.businessName;
  }
  if (out.websiteUrl === undefined && out.website !== undefined) {
    out.websiteUrl = out.website;
  }
  if (out.industry === undefined && out.industrySlug !== undefined) {
    out.industry = out.industrySlug;
  }
  if (out.employeeCountRaw === undefined && out.employeeCount !== undefined) {
    out.employeeCountRaw = out.employeeCount;
  }
  if (out.potentialServices === undefined && out.services !== undefined) {
    out.potentialServices = out.services;
  }
  if (out.notes === undefined && out.researchNote !== undefined) {
    out.notes = out.researchNote;
  }
  return out;
}

const createProspectRouteSchema = prospectCreateSchema.extend({
  ownerUserId: z.string().trim().min(1).optional().nullable(),
  followUpDate: z.string().trim().max(64).optional().nullable(),
});

const updateProspectRouteSchema = prospectUpdateSchema.extend({
  closedReason: z.string().trim().max(1000).optional().nullable(),
  ownerUserId: z.string().trim().min(1).optional().nullable(),
  followUpDate: z.string().trim().max(64).optional().nullable(),
});

type ProspectRow = typeof prospects.$inferSelect;
type EnrollmentRow = typeof enrollments.$inferSelect;

interface HydratedProspect extends ProspectRow {
  opportunities: OpportunitySlug[];
  services: PotentialServiceSlug[];
  gates: {
    research: GateResult;
    qualification: GateResult;
    enrollment: GateResult;
  };
  ownerName: string | null;
}

function buildHydratedProspect(
  row: ProspectRow,
  opportunities: OpportunitySlug[],
  services: PotentialServiceSlug[],
  isSuppressed: boolean,
  hasActiveEnrollment: boolean,
  ownerName: string | null,
): HydratedProspect {
  const gateInput = {
    industry: row.industrySlug,
    businessTypeId: row.businessTypeId,
    companySize: row.companySize as CompanySize,
    opportunities,
    potentialServices: services,
    fit: row.fit as FitLevel,
    priority: row.priority as PriorityLevel,
    countryCode: row.countryCode,
    contactName: row.contactName,
    contactRole: row.contactRole,
    contactEmail: row.contactEmail,
    contactQuality: row.contactQuality as ContactQuality,
    contactability: row.contactability as Contactability,
    suppressed: isSuppressed,
  };

  const research = evaluateResearchGate(gateInput);
  const qualification = evaluateQualificationGate(gateInput);
  const enrollment = evaluateEnrollmentGate({
    stage: row.stage as PipelineStage,
    priority: row.priority as PriorityLevel,
    fit: row.fit as FitLevel,
    contactEmail: row.contactEmail,
    contactability: row.contactability as Contactability,
    suppressed: isSuppressed,
    hasActiveEnrollment,
  });

  return {
    ...row,
    opportunities,
    services,
    gates: { research, qualification, enrollment },
    ownerName,
  };
}

function isProspectReady(p: HydratedProspect): boolean {
  switch (p.stage) {
    case "NEW":
      return p.gates.research.passed;
    case "RESEARCHED":
      return p.gates.qualification.passed;
    case "QUALIFIED":
    case "CONTACTED":
    case "FOLLOW_UP":
      return p.gates.enrollment.passed;
    case "REPLIED":
    case "MEETING":
    case "PROPOSAL":
    case "WON":
      return true;
    case "LOST":
    case "DISQUALIFIED":
      return false;
    default:
      return false;
  }
}

async function hydrateSingleProspect(
  db: DrizzleD1,
  workspaceId: string,
  row: ProspectRow,
): Promise<
  HydratedProspect & {
    events: (typeof prospectEvents.$inferSelect)[];
    activeEnrollment: EnrollmentRow | null;
  }
> {
  const [oppRows, svcRows, eventRows, activeEnrollments, ownerRows, supRows] =
    await Promise.all([
      db
        .select({ slug: prospectOpportunities.opportunitySlug })
        .from(prospectOpportunities)
        .where(
          and(
            eq(prospectOpportunities.workspaceId, workspaceId),
            eq(prospectOpportunities.prospectId, row.id),
          ),
        ),
      db
        .select({ slug: prospectServices.serviceSlug })
        .from(prospectServices)
        .where(
          and(
            eq(prospectServices.workspaceId, workspaceId),
            eq(prospectServices.prospectId, row.id),
          ),
        ),
      db
        .select()
        .from(prospectEvents)
        .where(
          and(
            eq(prospectEvents.workspaceId, workspaceId),
            eq(prospectEvents.prospectId, row.id),
          ),
        )
        .orderBy(desc(prospectEvents.createdAt)),
      db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.workspaceId, workspaceId),
            eq(enrollments.prospectId, row.id),
            eq(enrollments.status, "ACTIVE"),
          ),
        ),
      row.ownerUserId
        ? db
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, row.ownerUserId))
        : Promise.resolve([]),
      row.contactEmailNormalized
        ? db
            .select({ id: suppressions.id })
            .from(suppressions)
            .where(
              and(
                eq(suppressions.workspaceId, workspaceId),
                eq(suppressions.emailNormalized, row.contactEmailNormalized),
              ),
            )
        : Promise.resolve([]),
    ]);

  const opps = oppRows.map((o) => o.slug as OpportunitySlug);
  const svcs = svcRows.map((s) => s.slug as PotentialServiceSlug);
  const activeEnrollment = activeEnrollments[0] ?? null;
  const ownerName = ownerRows[0]?.name ?? null;
  const isSuppressed = supRows.length > 0;

  const hydrated = buildHydratedProspect(
    row,
    opps,
    svcs,
    isSuppressed,
    Boolean(activeEnrollment),
    ownerName,
  );

  return {
    ...hydrated,
    events: eventRows,
    activeEnrollment,
  };
}

export const prospectsRoutes = new Hono<AppEnv>();

prospectsRoutes.use("*", requireSession);

prospectsRoutes.get("/", async (c) => {
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const stageFilter = c.req.query("stage")?.trim() || undefined;
  const searchFilter = c.req.query("search")?.trim().toLowerCase() || undefined;
  const ownerIdFilter = c.req.query("ownerId")?.trim() || undefined;
  const readinessFilter = c.req.query("readiness")?.trim() || undefined;
  const industryFilter = c.req.query("industry")?.trim() || undefined;

  const [allRows, oppRows, svcRows, supRows, activeEnrRows, userRows] =
    await Promise.all([
      db
        .select()
        .from(prospects)
        .where(
          and(
            eq(prospects.workspaceId, session.workspaceId),
            isNull(prospects.deletedAt),
          ),
        )
        .orderBy(desc(prospects.createdAt)),
      db
        .select({
          prospectId: prospectOpportunities.prospectId,
          slug: prospectOpportunities.opportunitySlug,
        })
        .from(prospectOpportunities)
        .where(eq(prospectOpportunities.workspaceId, session.workspaceId)),
      db
        .select({
          prospectId: prospectServices.prospectId,
          slug: prospectServices.serviceSlug,
        })
        .from(prospectServices)
        .where(eq(prospectServices.workspaceId, session.workspaceId)),
      db
        .select({ emailNormalized: suppressions.emailNormalized })
        .from(suppressions)
        .where(eq(suppressions.workspaceId, session.workspaceId)),
      db
        .select({ prospectId: enrollments.prospectId })
        .from(enrollments)
        .where(
          and(
            eq(enrollments.workspaceId, session.workspaceId),
            eq(enrollments.status, "ACTIVE"),
          ),
        ),
      db
        .select({ id: users.id, name: users.name })
        .from(workspaceMembers)
        .innerJoin(users, eq(workspaceMembers.userId, users.id))
        .where(eq(workspaceMembers.workspaceId, session.workspaceId)),
    ]);

  const oppMap = new Map<string, OpportunitySlug[]>();
  for (const r of oppRows) {
    const arr = oppMap.get(r.prospectId) ?? [];
    arr.push(r.slug as OpportunitySlug);
    oppMap.set(r.prospectId, arr);
  }

  const svcMap = new Map<string, PotentialServiceSlug[]>();
  for (const r of svcRows) {
    const arr = svcMap.get(r.prospectId) ?? [];
    arr.push(r.slug as PotentialServiceSlug);
    svcMap.set(r.prospectId, arr);
  }

  const suppressedEmails = new Set(supRows.map((s) => s.emailNormalized));
  const activeEnrolledIds = new Set(activeEnrRows.map((e) => e.prospectId));
  const userNames = new Map(userRows.map((u) => [u.id, u.name]));

  const stageCounts: Record<PipelineStage, number> = Object.fromEntries(
    STAGES.map((s) => [s, 0]),
  ) as Record<PipelineStage, number>;

  let readyToResearch = 0;
  let readyToQualify = 0;
  let readyToEnroll = 0;
  let activeOutreach = 0;

  const allHydrated: HydratedProspect[] = [];

  for (const row of allRows) {
    const stageKey = row.stage as PipelineStage;
    if (stageKey in stageCounts) {
      stageCounts[stageKey] += 1;
    }

    const hydrated = buildHydratedProspect(
      row,
      oppMap.get(row.id) ?? [],
      svcMap.get(row.id) ?? [],
      Boolean(
        row.contactEmailNormalized &&
          suppressedEmails.has(row.contactEmailNormalized),
      ),
      activeEnrolledIds.has(row.id),
      row.ownerUserId ? (userNames.get(row.ownerUserId) ?? null) : null,
    );

    if (row.stage === "NEW" && hydrated.gates.research.passed) {
      readyToResearch += 1;
    }
    if (row.stage === "RESEARCHED" && hydrated.gates.qualification.passed) {
      readyToQualify += 1;
    }
    if (hydrated.gates.enrollment.passed) {
      readyToEnroll += 1;
    }
    if (activeEnrolledIds.has(row.id)) {
      activeOutreach += 1;
    }

    allHydrated.push(hydrated);
  }

  const filtered = allHydrated.filter((p) => {
    if (stageFilter && p.stage !== stageFilter) return false;
    if (ownerIdFilter && p.ownerUserId !== ownerIdFilter) return false;
    if (industryFilter && p.industrySlug !== industryFilter) return false;
    if (readinessFilter === "READY" && !isProspectReady(p)) return false;
    if (readinessFilter === "NEEDS_WORK" && isProspectReady(p)) return false;
    if (searchFilter) {
      const haystack = [
        p.businessName,
        p.domainNormalized,
        p.website,
        p.contactName,
        p.contactEmail,
        p.city,
        p.region,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(searchFilter)) return false;
    }
    return true;
  });

  return c.json(
    {
      prospects: filtered,
      stageCounts,
      metrics: {
        total: allHydrated.length,
        readyToResearch,
        readyToQualify,
        readyToEnroll,
        activeOutreach,
      },
    },
    200,
  );
});

prospectsRoutes.post("/", async (c) => {
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const normalizedInput = normalizeProspectPayload(
    rawBody as Record<string, unknown>,
  );
  const explicitCompanySize =
    normalizedInput.companySize !== undefined &&
    normalizedInput.companySize !== null;

  const parsed = createProspectRouteSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid prospect payload", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;
  const session = c.get("session");
  const db = createDb(c.env.DB);

  if (data.priority === "DISQUALIFIED") {
    return c.json(
      {
        error:
          "New prospects start in stage NEW and cannot be created with priority Disqualified",
      },
      400,
    );
  }

  // Enforce opportunity rules for stage NEW
  const uniqueOpps = Array.from(new Set(data.opportunities));
  const oppCheck = validateOpportunitiesForStage("NEW", uniqueOpps);
  if (!oppCheck.valid) {
    return c.json({ error: oppCheck.reason }, 400);
  }

  // Validate businessTypeId belongs to this workspace if provided
  if (data.businessTypeId) {
    const [bt] = await db
      .select({ id: businessTypes.id, industrySlug: businessTypes.industrySlug })
      .from(businessTypes)
      .where(
        and(
          eq(businessTypes.id, data.businessTypeId),
          eq(businessTypes.workspaceId, session.workspaceId),
        ),
      );
    if (!bt) {
      return c.json({ error: "Business type not found in this workspace" }, 400);
    }
    if (data.industry && bt.industrySlug !== data.industry) {
      return c.json(
        { error: "Business type does not belong to the selected industry" },
        400,
      );
    }
  }

  if (data.ownerUserId) {
    const [member] = await db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, session.workspaceId),
          eq(workspaceMembers.userId, data.ownerUserId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );
    if (!member) {
      return c.json({ error: "Owner user is not an active member of this workspace" }, 400);
    }
  }

  const emailNormalized = data.contactEmail
    ? normalizeEmail(data.contactEmail)
    : null;
  const domainNormalized = normalizeDomain(data.domain ?? data.websiteUrl);

  if (emailNormalized) {
    const [dup] = await db
      .select({ id: prospects.id })
      .from(prospects)
      .where(
        and(
          eq(prospects.workspaceId, session.workspaceId),
          eq(prospects.contactEmailNormalized, emailNormalized),
          isNull(prospects.deletedAt),
        ),
      );
    if (dup) {
      return c.json(
        { error: "A prospect with this contact email already exists" },
        409,
      );
    }
  }

  const companySize: CompanySize = explicitCompanySize
    ? data.companySize
    : data.employeeCountRaw !== undefined && data.employeeCountRaw !== null
      ? deriveCompanySize(data.employeeCountRaw)
      : "UNKNOWN";

  const employeeCount = parseEmployeeCountInt(data.employeeCountRaw);
  const id = `prs_${randomHex(12)}`;
  const nowIso = new Date().toISOString();

  await db.insert(prospects).values({
    id,
    workspaceId: session.workspaceId,
    businessName: data.companyName,
    website: data.websiteUrl ?? null,
    domainNormalized,
    industrySlug: data.industry ?? null,
    businessTypeId: data.businessTypeId ?? null,
    companySize,
    employeeCount,
    city: data.city ?? null,
    region: data.region ?? null,
    countryCode: data.countryCode ?? null,
    market: data.market ?? null,
    fit: data.fit,
    priority: data.priority,
    stage: "NEW",
    contactability: "OK",
    contactName: data.contactName ?? null,
    contactEmail: data.contactEmail ?? null,
    contactEmailNormalized: emailNormalized,
    contactPhone: data.contactPhone ?? null,
    contactRole: data.contactRole ?? null,
    contactQuality: data.contactQuality,
    ownerUserId: data.ownerUserId ?? session.userId,
    researchNote: data.notes ?? null,
    followUpDate: data.followUpDate ?? null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  if (uniqueOpps.length > 0) {
    await db
      .insert(prospectOpportunities)
      .values(
        uniqueOpps.map((slug) => ({
          workspaceId: session.workspaceId,
          prospectId: id,
          opportunitySlug: slug,
        })),
      )
      .onConflictDoNothing();
  }

  const uniqueServices = Array.from(new Set(data.potentialServices));
  if (uniqueServices.length > 0) {
    await db
      .insert(prospectServices)
      .values(
        uniqueServices.map((slug) => ({
          workspaceId: session.workspaceId,
          prospectId: id,
          serviceSlug: slug,
        })),
      )
      .onConflictDoNothing();
  }

  await db.insert(prospectEvents).values({
    id: `pe_${randomHex(12)}`,
    workspaceId: session.workspaceId,
    prospectId: id,
    actorUserId: session.userId,
    kind: "CREATED",
    toStage: "NEW",
  });

  const [createdRow] = await db
    .select()
    .from(prospects)
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  const hydrated = await hydrateSingleProspect(
    db,
    session.workspaceId,
    createdRow,
  );

  return c.json({ prospect: hydrated }, 201);
});

prospectsRoutes.get("/:id", async (c) => {
  const id = c.req.param("id");
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [row] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, id),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!row) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  const hydrated = await hydrateSingleProspect(db, session.workspaceId, row);
  return c.json({ prospect: hydrated }, 200);
});

prospectsRoutes.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const rawBody = await c.req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [existing] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, id),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!existing) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  const normalizedInput = normalizeProspectPayload(
    rawBody as Record<string, unknown>,
  );
  const parsed = updateProspectRouteSchema.safeParse(normalizedInput);
  if (!parsed.success) {
    return c.json(
      { error: "Invalid prospect update", details: parsed.error.flatten() },
      400,
    );
  }

  const data = parsed.data;

  // Enforce DISQUALIFIED priority invariant and WON terminal guard
  const disqualifying = data.priority === "DISQUALIFIED";
  if (disqualifying && existing.stage === "WON") {
    return c.json(
      { error: "Won is a terminal stage and cannot be disqualified" },
      422,
    );
  }

  const effectiveClosedReason = (
    data.closedReason ??
    existing.closedReason ??
    ""
  ).trim();

  if (disqualifying && effectiveClosedReason.length < 3) {
    return c.json(
      {
        error:
          "A closed reason of at least 3 characters is required when setting priority to Disqualified",
      },
      400,
    );
  }

  if (
    data.closedReason !== undefined &&
    (existing.stage === "LOST" || existing.stage === "DISQUALIFIED") &&
    (data.closedReason ?? "").trim().length < 3
  ) {
    return c.json(
      {
        error:
          "A closed reason of at least 3 characters is required while stage is Lost or Disqualified",
      },
      400,
    );
  }

  const effectiveStage: PipelineStage = disqualifying
    ? "DISQUALIFIED"
    : (existing.stage as PipelineStage);

  // Enforce UNKNOWN opportunity exclusivity & stage rule
  if (data.opportunities !== undefined) {
    const uniqueOpps = Array.from(new Set(data.opportunities));
    const oppCheck = validateOpportunitiesForStage(effectiveStage, uniqueOpps);
    if (!oppCheck.valid) {
      return c.json({ error: oppCheck.reason }, 400);
    }
  }

  // Validate businessTypeId belongs to this workspace and matches industry
  const targetIndustry =
    data.industry !== undefined ? data.industry : existing.industrySlug;
  const targetBusinessTypeId =
    data.businessTypeId !== undefined
      ? data.businessTypeId
      : existing.businessTypeId;

  if (
    targetBusinessTypeId !== null &&
    (data.businessTypeId !== undefined || data.industry !== undefined)
  ) {
    const [bt] = await db
      .select({ id: businessTypes.id, industrySlug: businessTypes.industrySlug })
      .from(businessTypes)
      .where(
        and(
          eq(businessTypes.id, targetBusinessTypeId),
          eq(businessTypes.workspaceId, session.workspaceId),
        ),
      );
    if (!bt) {
      return c.json({ error: "Business type not found in this workspace" }, 400);
    }
    if (targetIndustry && bt.industrySlug !== targetIndustry) {
      return c.json(
        { error: "Business type does not belong to the selected industry" },
        400,
      );
    }
  }

  if (data.ownerUserId !== undefined && data.ownerUserId !== null) {
    const [member] = await db
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, session.workspaceId),
          eq(workspaceMembers.userId, data.ownerUserId),
          eq(workspaceMembers.status, "ACTIVE"),
        ),
      );
    if (!member) {
      return c.json({ error: "Owner user is not an active member of this workspace" }, 400);
    }
  }

  const updates: Partial<typeof prospects.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };

  if (data.companyName !== undefined) updates.businessName = data.companyName;
  if (data.websiteUrl !== undefined) {
    updates.website = data.websiteUrl;
    if (data.domain === undefined) {
      updates.domainNormalized = normalizeDomain(data.websiteUrl);
    }
  }
  if (data.domain !== undefined) {
    updates.domainNormalized = normalizeDomain(data.domain);
  }
  if (data.industry !== undefined) updates.industrySlug = data.industry;
  if (data.businessTypeId !== undefined) {
    updates.businessTypeId = data.businessTypeId;
  }
  if (data.employeeCountRaw !== undefined) {
    updates.employeeCount = parseEmployeeCountInt(data.employeeCountRaw);
    if (data.companySize === undefined && existing.companySize === "UNKNOWN") {
      updates.companySize = deriveCompanySize(data.employeeCountRaw);
    }
  }
  if (data.companySize !== undefined) updates.companySize = data.companySize;
  if (data.city !== undefined) updates.city = data.city;
  if (data.region !== undefined) updates.region = data.region;
  if (data.countryCode !== undefined) updates.countryCode = data.countryCode;
  if (data.market !== undefined) updates.market = data.market;
  if (data.fit !== undefined) updates.fit = data.fit;
  if (data.priority !== undefined) updates.priority = data.priority;
  if (data.contactability !== undefined) {
    updates.contactability = data.contactability;
  }
  if (data.contactName !== undefined) updates.contactName = data.contactName;
  if (data.contactRole !== undefined) updates.contactRole = data.contactRole;
  if (data.contactPhone !== undefined) updates.contactPhone = data.contactPhone;
  if (data.contactQuality !== undefined) {
    updates.contactQuality = data.contactQuality;
  }
  if (data.notes !== undefined) updates.researchNote = data.notes;
  if (data.ownerUserId !== undefined) updates.ownerUserId = data.ownerUserId;
  if (data.followUpDate !== undefined) updates.followUpDate = data.followUpDate;
  if (data.closedReason !== undefined) updates.closedReason = data.closedReason;

  if (data.contactEmail !== undefined) {
    const emailNorm = data.contactEmail
      ? normalizeEmail(data.contactEmail)
      : null;
    if (emailNorm) {
      const [dup] = await db
        .select({ id: prospects.id })
        .from(prospects)
        .where(
          and(
            eq(prospects.workspaceId, session.workspaceId),
            eq(prospects.contactEmailNormalized, emailNorm),
            isNull(prospects.deletedAt),
            ne(prospects.id, id),
          ),
        );
      if (dup) {
        return c.json(
          { error: "Another prospect with this contact email already exists" },
          409,
        );
      }
    }
    updates.contactEmail = data.contactEmail;
    updates.contactEmailNormalized = emailNorm;
  }

  if (disqualifying) {
    updates.stage = "DISQUALIFIED";
    updates.closedReason = effectiveClosedReason;
  }

  await db
    .update(prospects)
    .set(updates)
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  if (data.opportunities !== undefined) {
    await db
      .delete(prospectOpportunities)
      .where(
        and(
          eq(prospectOpportunities.workspaceId, session.workspaceId),
          eq(prospectOpportunities.prospectId, id),
        ),
      );
    const uniqueOpps = Array.from(new Set(data.opportunities));
    if (uniqueOpps.length > 0) {
      await db
        .insert(prospectOpportunities)
        .values(
          uniqueOpps.map((slug) => ({
            workspaceId: session.workspaceId,
            prospectId: id,
            opportunitySlug: slug,
          })),
        )
        .onConflictDoNothing();
    }
  }

  if (data.potentialServices !== undefined) {
    await db
      .delete(prospectServices)
      .where(
        and(
          eq(prospectServices.workspaceId, session.workspaceId),
          eq(prospectServices.prospectId, id),
        ),
      );
    const uniqueSvcs = Array.from(new Set(data.potentialServices));
    if (uniqueSvcs.length > 0) {
      await db
        .insert(prospectServices)
        .values(
          uniqueSvcs.map((slug) => ({
            workspaceId: session.workspaceId,
            prospectId: id,
            serviceSlug: slug,
          })),
        )
        .onConflictDoNothing();
    }
  }

  if (disqualifying) {
    await stopActiveEnrollmentsForProspect(
      db,
      c.env,
      session.workspaceId,
      id,
      `Prospect disqualified: ${effectiveClosedReason}`,
    );

    if (existing.stage !== "DISQUALIFIED") {
      await db.insert(prospectEvents).values({
        id: `pe_${randomHex(12)}`,
        workspaceId: session.workspaceId,
        prospectId: id,
        actorUserId: session.userId,
        kind: "STAGE_CHANGED",
        fromStage: existing.stage,
        toStage: "DISQUALIFIED",
        reason: effectiveClosedReason,
      });
    }
  }

  const [updatedRow] = await db
    .select()
    .from(prospects)
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  const hydrated = await hydrateSingleProspect(
    db,
    session.workspaceId,
    updatedRow,
  );

  return c.json({ prospect: hydrated }, 200);
});

prospectsRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [existing] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, id),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!existing) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  const body = (await c.req.json().catch(() => null)) as
    | { suppress?: boolean; addSuppression?: boolean }
    | null;
  const shouldSuppress =
    c.req.query("suppress") === "true" ||
    body?.suppress === true ||
    body?.addSuppression === true;

  const deletedAt = String(Date.now());
  await db
    .update(prospects)
    .set({
      deletedAt,
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  const stoppedEnrollments = await stopActiveEnrollmentsForProspect(
    db,
    c.env,
    session.workspaceId,
    id,
    "Prospect deleted",
  );

  if (shouldSuppress && existing.contactEmail && existing.contactEmailNormalized) {
    await db
      .insert(suppressions)
      .values({
        id: `sup_${randomHex(12)}`,
        workspaceId: session.workspaceId,
        email: existing.contactEmail,
        emailNormalized: existing.contactEmailNormalized,
        reason: "DO_NOT_CONTACT",
        source: "prospect_delete",
      })
      .onConflictDoNothing();
  }

  await db.insert(prospectEvents).values({
    id: `pe_${randomHex(12)}`,
    workspaceId: session.workspaceId,
    prospectId: id,
    actorUserId: session.userId,
    kind: "DELETED",
    payloadJson: JSON.stringify({
      suppressed: shouldSuppress,
      stoppedEnrollments,
    }),
  });

  return c.json({ ok: true, id, stoppedEnrollments }, 200);
});

prospectsRoutes.post("/:id/stage", async (c) => {
  const id = c.req.param("id");
  const rawBody = (await c.req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  if (!rawBody || typeof rawBody !== "object") {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [existing] = await db
    .select()
    .from(prospects)
    .where(
      and(
        eq(prospects.id, id),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!existing) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  const rawTo = rawBody.to ?? rawBody.toStage;
  const parsedTo = pipelineStageSchema.safeParse(rawTo);
  if (!parsedTo.success) {
    return c.json({ error: "Invalid target stage" }, 400);
  }
  const toStage = parsedTo.data;

  const closedReason =
    typeof rawBody.closedReason === "string" ? rawBody.closedReason : null;
  const rawOverrideReason =
    rawBody.overrideReason !== undefined
      ? rawBody.overrideReason
      : rawBody.gateOverrideReason;
  const overrideReasonStr =
    typeof rawOverrideReason === "string" ? rawOverrideReason.trim() : "";
  const overrideRequested = overrideReasonStr.length > 0;

  // Validate transition matrix + closedReason for LOST/DISQUALIFIED
  const fromStage = existing.stage as PipelineStage;
  const transition = validateStageTransition(fromStage, toStage, {
    closedReason,
  });
  if (!transition.allowed) {
    return c.json({ error: transition.reason }, 400);
  }

  // Hydrate current opportunities, services, and suppression for gate evaluation
  const hydratedBefore = await hydrateSingleProspect(
    db,
    session.workspaceId,
    existing,
  );

  let usedOverride = false;
  let gateMissingOnOverride: string[] = [];

  // Research Gate (NEW -> RESEARCHED): NEVER overridable, even for OWNER
  if (fromStage === "NEW" && toStage === "RESEARCHED") {
    if (!hydratedBefore.gates.research.passed) {
      return c.json(
        {
          error: "Research gate not satisfied",
          gate: "RESEARCH",
          missing: hydratedBefore.gates.research.missing,
        },
        422,
      );
    }
  }

  // Qualification Gate (RESEARCHED -> QUALIFIED): overridable ONLY by OWNER/ADMIN with reason >= 10 chars
  if (fromStage === "RESEARCHED" && toStage === "QUALIFIED") {
    if (!hydratedBefore.gates.qualification.passed) {
      if (!overrideRequested) {
        return c.json(
          {
            error: "Qualification gate not satisfied",
            gate: "QUALIFICATION",
            missing: hydratedBefore.gates.qualification.missing,
          },
          422,
        );
      }

      if (session.role !== "OWNER" && session.role !== "ADMIN") {
        return c.json(
          {
            error:
              "Only workspace owners and admins can override the qualification gate",
            gate: "QUALIFICATION",
            missing: hydratedBefore.gates.qualification.missing,
          },
          403,
        );
      }

      const schemaCheck = stageTransitionSchema.safeParse({
        to: toStage,
        closedReason,
        gateOverrideReason: overrideReasonStr,
      });
      if (!schemaCheck.success) {
        return c.json(
          {
            error: "Gate override reason must be at least 10 characters",
            details: schemaCheck.error.flatten(),
          },
          400,
        );
      }

      usedOverride = true;
      gateMissingOnOverride = hydratedBefore.gates.qualification.missing;
    }
  }

  const nowIso = new Date().toISOString();
  const updates: Partial<typeof prospects.$inferInsert> = {
    stage: toStage,
    updatedAt: nowIso,
  };

  if (toStage === "LOST" || toStage === "DISQUALIFIED") {
    updates.closedReason = closedReason!.trim();
  }
  if (toStage === "DISQUALIFIED") {
    updates.priority = "DISQUALIFIED";
  } else if (
    fromStage === "DISQUALIFIED" &&
    toStage === "NEW" &&
    existing.priority === "DISQUALIFIED"
  ) {
    updates.priority = "MEDIUM";
  }
  if (usedOverride) {
    updates.gateOverrideReason = overrideReasonStr;
  }

  await db
    .update(prospects)
    .set(updates)
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  if (toStage === "LOST" || toStage === "DISQUALIFIED") {
    await stopActiveEnrollmentsForProspect(
      db,
      c.env,
      session.workspaceId,
      id,
      `Stage changed to ${toStage}: ${closedReason!.trim()}`,
    );
  }

  await db.insert(prospectEvents).values({
    id: `pe_${randomHex(12)}`,
    workspaceId: session.workspaceId,
    prospectId: id,
    actorUserId: session.userId,
    kind: usedOverride ? "STAGE_CHANGED_OVERRIDE" : "STAGE_CHANGED",
    fromStage,
    toStage,
    reason: usedOverride ? overrideReasonStr : (closedReason?.trim() ?? null),
    payloadJson: usedOverride
      ? JSON.stringify({ overriddenMissing: gateMissingOnOverride })
      : null,
  });

  await db.insert(auditLogs).values({
    id: `aud_${randomHex(12)}`,
    workspaceId: session.workspaceId,
    actorUserId: session.userId,
    action: usedOverride
      ? "PROSPECT_QUALIFICATION_GATE_OVERRIDE"
      : "PROSPECT_STAGE_CHANGED",
    entityType: "prospect",
    entityId: id,
    detailsJson: JSON.stringify({
      fromStage,
      toStage,
      closedReason: closedReason?.trim() ?? null,
      overrideReason: usedOverride ? overrideReasonStr : null,
      overriddenMissing: usedOverride ? gateMissingOnOverride : undefined,
    }),
  });

  const [updatedRow] = await db
    .select()
    .from(prospects)
    .where(
      and(eq(prospects.id, id), eq(prospects.workspaceId, session.workspaceId)),
    );

  const hydratedAfter = await hydrateSingleProspect(
    db,
    session.workspaceId,
    updatedRow,
  );

  return c.json({ prospect: hydratedAfter, overridden: usedOverride }, 200);
});

prospectsRoutes.post("/:id/suggest-services", async (c) => {
  const id = c.req.param("id");
  const session = c.get("session");
  const db = createDb(c.env.DB);

  const [existing] = await db
    .select({ id: prospects.id })
    .from(prospects)
    .where(
      and(
        eq(prospects.id, id),
        eq(prospects.workspaceId, session.workspaceId),
        isNull(prospects.deletedAt),
      ),
    );

  if (!existing) {
    return c.json({ error: "Prospect not found" }, 404);
  }

  const oppRows = await db
    .select({ slug: prospectOpportunities.opportunitySlug })
    .from(prospectOpportunities)
    .where(
      and(
        eq(prospectOpportunities.workspaceId, session.workspaceId),
        eq(prospectOpportunities.prospectId, id),
      ),
    );

  const currentOpps = oppRows.map((r) => r.slug as OpportunitySlug);
  const suggested = suggestServicesForOpportunities(currentOpps);

  if (suggested.length > 0) {
    await db
      .insert(prospectServices)
      .values(
        suggested.map((slug) => ({
          workspaceId: session.workspaceId,
          prospectId: id,
          serviceSlug: slug,
        })),
      )
      .onConflictDoNothing();
  }

  const updatedRows = await db
    .select({ slug: prospectServices.serviceSlug })
    .from(prospectServices)
    .where(
      and(
        eq(prospectServices.workspaceId, session.workspaceId),
        eq(prospectServices.prospectId, id),
      ),
    );

  const services = updatedRows.map((r) => r.slug as PotentialServiceSlug);

  return c.json({ services, suggested }, 200);
});
