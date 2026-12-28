import {
  OPPORTUNITY_SERVICE_MAP,
  humanLabel,
  type CompanySize,
  type ContactQuality,
  type ContactRole,
  type Contactability,
  type FitLevel,
  type IndustrySlug,
  type OpportunitySlug,
  type PipelineStage,
  type PotentialServiceSlug,
  type PriorityLevel,
} from "./taxonomy";

export interface GateInput {
  industry?: IndustrySlug | string | null;
  businessTypeId?: string | null;
  companySize?: CompanySize | null;
  opportunities?: readonly OpportunitySlug[] | null;
  potentialServices?: readonly PotentialServiceSlug[] | null;
  fit?: FitLevel | null;
  priority?: PriorityLevel | null;
  countryCode?: string | null;
  contactName?: string | null;
  contactRole?: ContactRole | string | null;
  contactEmail?: string | null;
  contactQuality?: ContactQuality | null;
  contactability?: Contactability | null;
  suppressed?: boolean | null;
}

export interface EnrollmentGateInput {
  stage: PipelineStage;
  priority?: PriorityLevel | null;
  fit?: FitLevel | null;
  contactEmail?: string | null;
  contactability?: Contactability | null;
  suppressed?: boolean | null;
  hasActiveEnrollment?: boolean | null;
}

export interface GateResult {
  passed: boolean;
  missing: string[];
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function mapCountToCompanySize(count: number): CompanySize {
  if (!Number.isFinite(count) || count < 1) return "UNKNOWN";
  if (count <= 1) return "SOLO";
  if (count <= 5) return "MICRO";
  if (count <= 20) return "SMALL";
  if (count <= 50) return "SMALL_MEDIUM";
  if (count <= 200) return "MEDIUM";
  return "LARGE";
}

function parsePositiveInt(raw: string): number {
  const cleaned = raw.replace(/,/g, "");
  return Number.parseInt(cleaned, 10);
}

/**
 * Derives canonical CompanySize from a numeric headcount or range string
 * (using the upper bound for ranges such as "11-50"), per TAXONOMY.md §3.
 */
export function deriveCompanySize(
  input: number | string | null | undefined,
): CompanySize {
  if (input === null || input === undefined) return "UNKNOWN";

  if (typeof input === "number") {
    return mapCountToCompanySize(input);
  }

  const trimmed = input.trim();
  if (!trimmed) return "UNKNOWN";

  // Range string e.g. "11-50", "2–5", "11 to 50" -> use upper bound
  const rangeMatch = trimmed.match(
    /^(\d[\d,]*)\s*(?:[-–—]|to)\s*(\d[\d,]*)\s*$/i,
  );
  if (rangeMatch) {
    const upper = parsePositiveInt(rangeMatch[2]);
    return mapCountToCompanySize(upper);
  }

  // Single number or open-ended lower bound e.g. "1", "201+"
  const singleMatch = trimmed.match(/^(\d[\d,]*)\+?$/);
  if (singleMatch) {
    const count = parsePositiveInt(singleMatch[1]);
    return mapCountToCompanySize(count);
  }

  return "UNKNOWN";
}

/**
 * Suggests deduplicated potential services for a set of opportunities,
 * preserving canonical order per TAXONOMY.md §6.
 */
export function suggestServicesForOpportunities(
  opps: readonly OpportunitySlug[],
): PotentialServiceSlug[] {
  const seen = new Set<PotentialServiceSlug>();
  for (const opp of opps) {
    const mapped = OPPORTUNITY_SERVICE_MAP[opp];
    if (!mapped) continue;
    for (const svc of mapped) {
      seen.add(svc);
    }
  }
  return Array.from(seen);
}

function hasNonEmptyText(val: string | null | undefined): boolean {
  return typeof val === "string" && val.trim().length > 0;
}

/**
 * Research gate (NEW -> RESEARCHED), per TAXONOMY.md §13.
 * Data completeness gate; cannot be overridden.
 */
export function evaluateResearchGate(p: GateInput): GateResult {
  const missing: string[] = [];

  if (!hasNonEmptyText(p.industry)) {
    missing.push("Industry is required");
  }
  if (!hasNonEmptyText(p.businessTypeId)) {
    missing.push("Business type is required");
  }
  if (!p.companySize || p.companySize === "UNKNOWN") {
    missing.push("Company size must be known");
  }
  const hasIdentifiedOpportunity =
    Array.isArray(p.opportunities) &&
    p.opportunities.some((o) => o !== "UNKNOWN");
  if (!hasIdentifiedOpportunity) {
    missing.push("At least one identified opportunity is required");
  }
  if (!p.fit || p.fit === "UNKNOWN") {
    missing.push("Fit assessment must be known");
  }
  if (!hasNonEmptyText(p.countryCode)) {
    missing.push("Country is required");
  }
  if (!hasNonEmptyText(p.contactName)) {
    missing.push("Contact name is required");
  }
  if (!hasNonEmptyText(p.contactRole)) {
    missing.push("Contact role is required");
  }

  return { passed: missing.length === 0, missing };
}

/**
 * Qualification gate (RESEARCHED -> QUALIFIED), per TAXONOMY.md §13.
 * Extends the research gate with fit, service, priority, email, quality,
 * contactability, and suppression checks.
 */
export function evaluateQualificationGate(p: GateInput): GateResult {
  const research = evaluateResearchGate(p);
  const missing = [...research.missing];

  if (p.fit !== "STRONG" && p.fit !== "GOOD") {
    if (p.fit && p.fit !== "UNKNOWN") {
      missing.push("Fit must be Strong or Good");
    }
  }
  if (!Array.isArray(p.potentialServices) || p.potentialServices.length === 0) {
    missing.push("At least one potential service is required");
  }
  if (p.priority !== "HIGH" && p.priority !== "MEDIUM") {
    missing.push("Priority must be High or Medium");
  }
  if (!hasNonEmptyText(p.contactEmail)) {
    missing.push("Contact email is required");
  }
  if (p.contactQuality === "BOUNCED") {
    missing.push("Contact email quality cannot be Bounced");
  }
  if (p.contactability !== "OK") {
    missing.push("Contactability must be OK");
  }
  if (p.suppressed === true) {
    missing.push("Prospect is on the suppression list");
  }

  return { passed: missing.length === 0, missing };
}

const ENROLLABLE_STAGES = new Set<PipelineStage>([
  "QUALIFIED",
  "CONTACTED",
  "FOLLOW_UP",
]);

/**
 * Enrollment gate for outreach sequences, per TAXONOMY.md §13.
 */
export function evaluateEnrollmentGate(p: EnrollmentGateInput): GateResult {
  const missing: string[] = [];

  if (!ENROLLABLE_STAGES.has(p.stage)) {
    missing.push("Stage must be Qualified, Contacted, or Follow-up");
  }
  if (!p.priority || p.priority === "LOW" || p.priority === "DISQUALIFIED") {
    missing.push("Priority cannot be Low or Disqualified");
  }
  if (!p.fit || p.fit === "POOR" || p.fit === "UNKNOWN") {
    missing.push("Fit cannot be Poor or Unknown");
  }
  if (!hasNonEmptyText(p.contactEmail)) {
    missing.push("Contact email is required");
  }
  if (p.contactability !== "OK") {
    missing.push("Contactability must be OK");
  }
  if (p.suppressed === true) {
    missing.push("Prospect is on the suppression list");
  }
  if (p.hasActiveEnrollment === true) {
    missing.push("Prospect already has an active enrollment");
  }

  return { passed: missing.length === 0, missing };
}

/**
 * Validates opportunity selections against stage rules (TAXONOMY.md §5):
 * UNKNOWN is mutually exclusive with all others and only permitted while stage === NEW.
 */
export function validateOpportunitiesForStage(
  stage: PipelineStage,
  opps: readonly OpportunitySlug[],
): { valid: boolean; reason?: string } {
  if (opps.includes("UNKNOWN")) {
    if (opps.some((o) => o !== "UNKNOWN")) {
      return {
        valid: false,
        reason: "Unknown opportunity cannot be combined with other opportunities",
      };
    }
    if (stage !== "NEW") {
      return {
        valid: false,
        reason: "Unknown opportunity is only permitted while stage is New",
      };
    }
  }
  return { valid: true };
}

export const MANUAL_STAGE_TRANSITIONS: Record<
  PipelineStage,
  readonly PipelineStage[]
> = {
  NEW: ["RESEARCHED", "DISQUALIFIED"],
  RESEARCHED: ["QUALIFIED", "NEW", "DISQUALIFIED", "LOST"],
  QUALIFIED: ["CONTACTED", "NEW", "RESEARCHED", "MEETING", "DISQUALIFIED", "LOST"],
  CONTACTED: ["FOLLOW_UP", "REPLIED", "MEETING", "PROPOSAL", "LOST", "DISQUALIFIED"],
  FOLLOW_UP: ["REPLIED", "MEETING", "PROPOSAL", "LOST", "DISQUALIFIED"],
  REPLIED: ["CONTACTED", "MEETING", "PROPOSAL", "LOST", "DISQUALIFIED"],
  MEETING: ["PROPOSAL", "WON", "LOST", "DISQUALIFIED"],
  PROPOSAL: ["WON", "LOST", "DISQUALIFIED"],
  WON: [],
  LOST: ["RESEARCHED"],
  DISQUALIFIED: ["NEW"],
};

export const SYSTEM_STAGE_TRANSITIONS: Record<
  PipelineStage,
  readonly PipelineStage[]
> = {
  NEW: [],
  RESEARCHED: [],
  QUALIFIED: ["CONTACTED"],
  CONTACTED: ["FOLLOW_UP", "REPLIED"],
  FOLLOW_UP: ["REPLIED"],
  REPLIED: [],
  MEETING: [],
  PROPOSAL: [],
  WON: [],
  LOST: [],
  DISQUALIFIED: [],
};

/**
 * Enforces the full stage transition matrix in TAXONOMY.md §14.
 */
export function validateStageTransition(
  from: PipelineStage,
  to: PipelineStage,
  opts?: { closedReason?: string | null; isSystem?: boolean },
): { allowed: boolean; reason?: string } {
  if (from === to) {
    return { allowed: false, reason: "Prospect is already in this stage" };
  }

  const allowedTargets = opts?.isSystem
    ? SYSTEM_STAGE_TRANSITIONS[from]
    : MANUAL_STAGE_TRANSITIONS[from];

  if (!allowedTargets.includes(to)) {
    if (from === "WON") {
      return { allowed: false, reason: "Won is a terminal stage" };
    }
    const fromLabel = humanLabel("stage", from);
    const toLabel = humanLabel("stage", to);
    return {
      allowed: false,
      reason: opts?.isSystem
        ? `System transition from ${fromLabel} to ${toLabel} is not permitted`
        : `Transition from ${fromLabel} to ${toLabel} is not permitted`,
    };
  }

  if (to === "LOST" || to === "DISQUALIFIED") {
    const trimmed = opts?.closedReason?.trim() ?? "";
    if (trimmed.length < 3) {
      return {
        allowed: false,
        reason: "A closed reason of at least 3 characters is required",
      };
    }
  }

  return { allowed: true };
}

/**
 * Workspace-wide daily sending ramp: min(workspaceCap, 5 * daysSinceDomainVerified).
 * Returns 0 if domainVerifiedAt is null, invalid, or in the future.
 */
export function computeWorkspaceDailySendCap(
  workspaceCap: number,
  domainVerifiedAt: Date | string | null,
  now: Date = new Date(),
): number {
  if (domainVerifiedAt === null || workspaceCap <= 0) {
    return 0;
  }

  const verifiedDate =
    domainVerifiedAt instanceof Date
      ? domainVerifiedAt
      : new Date(domainVerifiedAt);
  const verifiedMs = verifiedDate.getTime();
  if (Number.isNaN(verifiedMs)) {
    return 0;
  }

  const diffMs = now.getTime() - verifiedMs;
  if (diffMs < 0) {
    return 0;
  }

  const daysSinceVerified = Math.max(1, Math.floor(diffMs / MS_PER_DAY));
  return Math.min(workspaceCap, 5 * daysSinceVerified);
}
