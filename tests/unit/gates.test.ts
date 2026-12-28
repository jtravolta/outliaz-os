import { describe, expect, it } from "vitest";
import {
  COMPANY_SIZES,
  CONTACT_QUALITIES,
  CONTACT_ROLES,
  CONTACTABILITIES,
  FITS,
  INDUSTRIES,
  OPPORTUNITIES,
  OPPORTUNITY_SERVICE_MAP,
  POTENTIAL_SERVICES,
  PRIORITIES,
  SEEDED_BUSINESS_TYPES,
  STAGES,
  humanLabel,
} from "../../src/shared/taxonomy";
import {
  computeWorkspaceDailySendCap,
  deriveCompanySize,
  evaluateEnrollmentGate,
  evaluateQualificationGate,
  evaluateResearchGate,
  suggestServicesForOpportunities,
  validateOpportunitiesForStage,
  validateStageTransition,
  type EnrollmentGateInput,
  type GateInput,
} from "../../src/shared/gates";
import {
  credentialUpdateSchema,
  inviteCreateSchema,
  offerCreateSchema,
  offerUpdateSchema,
  prospectCreateSchema,
  prospectUpdateSchema,
  sequenceCreateSchema,
  sequenceStepCreateSchema,
  sequenceStepUpdateSchema,
  sequenceUpdateSchema,
  stageTransitionSchema,
  workspaceSettingsUpdateSchema,
} from "../../src/shared/schemas";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Canonical Taxonomy", () => {
  it("contains exact canonical counts from TAXONOMY.md", () => {
    expect(INDUSTRIES).toHaveLength(17);
    expect(SEEDED_BUSINESS_TYPES).toHaveLength(62);
    expect(COMPANY_SIZES).toHaveLength(7);
    expect(OPPORTUNITIES).toHaveLength(14);
    expect(POTENTIAL_SERVICES).toHaveLength(15);
    expect(FITS).toHaveLength(5);
    expect(PRIORITIES).toHaveLength(4);
    expect(CONTACT_ROLES).toHaveLength(10);
    expect(CONTACT_QUALITIES).toHaveLength(5);
    expect(STAGES).toHaveLength(11);
    expect(CONTACTABILITIES).toHaveLength(4);
  });

  it("maps every seeded business type to a valid industry and unique slug", () => {
    const industrySlugs = new Set(INDUSTRIES.map((i) => i.slug));
    const btSlugs = new Set<string>();
    for (const bt of SEEDED_BUSINESS_TYPES) {
      expect(industrySlugs.has(bt.industrySlug)).toBe(true);
      expect(btSlugs.has(bt.slug)).toBe(false);
      btSlugs.add(bt.slug);
    }
  });

  it("maps every opportunity slug in OPPORTUNITY_SERVICE_MAP", () => {
    for (const opp of OPPORTUNITIES) {
      expect(OPPORTUNITY_SERVICE_MAP[opp]).toBeDefined();
    }
    expect(OPPORTUNITY_SERVICE_MAP.UNKNOWN).toEqual([]);
  });

  it("formats clean human labels without raw underscores", () => {
    expect(humanLabel("opportunity", "OUTDATED_WEBSITE")).toBe("Outdated website");
    expect(humanLabel("industry", "PROPERTY_REAL_ESTATE")).toBe("Property & Real Estate");
    expect(humanLabel("stage", "FOLLOW_UP")).toBe("Follow-up");
    expect(humanLabel("companySize", "SMALL_MEDIUM")).toBe("Small–Medium");
    expect(humanLabel("potentialService", "UI_UX_DESIGN")).toBe("UI/UX design");
    expect(humanLabel("contactRole", "MANAGING_DIRECTOR")).toBe("Managing Director");
    expect(humanLabel("contactability", "DO_NOT_CONTACT")).toBe("Do not contact");

    // Every canonical slug across all kinds should produce a label without underscores
    for (const opp of OPPORTUNITIES) {
      expect(humanLabel("opportunity", opp)).not.toContain("_");
    }
    for (const svc of POTENTIAL_SERVICES) {
      expect(humanLabel("potentialService", svc)).not.toContain("_");
    }
    for (const stage of STAGES) {
      expect(humanLabel("stage", stage)).not.toContain("_");
    }
    for (const role of CONTACT_ROLES) {
      expect(humanLabel("contactRole", role)).not.toContain("_");
    }
  });
});

describe("deriveCompanySize", () => {
  it("derives sizes from numeric employee counts", () => {
    expect(deriveCompanySize(1)).toBe("SOLO");
    expect(deriveCompanySize(2)).toBe("MICRO");
    expect(deriveCompanySize(5)).toBe("MICRO");
    expect(deriveCompanySize(6)).toBe("SMALL");
    expect(deriveCompanySize(20)).toBe("SMALL");
    expect(deriveCompanySize(21)).toBe("SMALL_MEDIUM");
    expect(deriveCompanySize(50)).toBe("SMALL_MEDIUM");
    expect(deriveCompanySize(51)).toBe("MEDIUM");
    expect(deriveCompanySize(200)).toBe("MEDIUM");
    expect(deriveCompanySize(201)).toBe("LARGE");
    expect(deriveCompanySize(5000)).toBe("LARGE");
  });

  it("derives sizes from range strings using upper bound", () => {
    expect(deriveCompanySize("11-50")).toBe("SMALL_MEDIUM");
    expect(deriveCompanySize("2–5")).toBe("MICRO");
    expect(deriveCompanySize("51-200")).toBe("MEDIUM");
    expect(deriveCompanySize("201+")).toBe("LARGE");
    expect(deriveCompanySize("1")).toBe("SOLO");
  });

  it("returns UNKNOWN for null, undefined, empty, or invalid inputs", () => {
    expect(deriveCompanySize(null)).toBe("UNKNOWN");
    expect(deriveCompanySize(undefined)).toBe("UNKNOWN");
    expect(deriveCompanySize("")).toBe("UNKNOWN");
    expect(deriveCompanySize("   ")).toBe("UNKNOWN");
    expect(deriveCompanySize(0)).toBe("UNKNOWN");
    expect(deriveCompanySize(-5)).toBe("UNKNOWN");
    expect(deriveCompanySize("unknown")).toBe("UNKNOWN");
  });
});

describe("suggestServicesForOpportunities", () => {
  it("suggests mapped services in order", () => {
    expect(
      suggestServicesForOpportunities(["OUTDATED_WEBSITE", "NO_ONLINE_BOOKING"]),
    ).toEqual(["WEBSITE_REDESIGN", "BOOKING_SYSTEM"]);
  });

  it("deduplicates when multiple opportunities map to WEBSITE_OPTIMISATION", () => {
    expect(
      suggestServicesForOpportunities([
        "POOR_MOBILE_EXPERIENCE",
        "WEAK_CONVERSION",
        "WEBSITE_PERFORMANCE",
        "SEO_DISCOVERABILITY",
      ]),
    ).toEqual(["WEBSITE_REDESIGN", "WEBSITE_OPTIMISATION", "LANDING_PAGE"]);
  });

  it("returns empty array for UNKNOWN", () => {
    expect(suggestServicesForOpportunities(["UNKNOWN"])).toEqual([]);
  });
});

describe("evaluateResearchGate", () => {
  const validResearchProspect: GateInput = {
    industry: "HEALTHCARE",
    businessTypeId: "bt_dentist",
    companySize: "SMALL",
    opportunities: ["OUTDATED_WEBSITE"],
    fit: "GOOD",
    countryCode: "GB",
    contactName: "Dr. Sarah Jones",
    contactRole: "OWNER",
  };

  it("passes when all 8 required fields are present and valid", () => {
    const res = evaluateResearchGate(validResearchProspect);
    expect(res.passed).toBe(true);
    expect(res.missing).toEqual([]);
  });

  it("fails with specific missing items when any of the 8 fields is missing", () => {
    const emptyRes = evaluateResearchGate({
      industry: null,
      businessTypeId: null,
      companySize: "UNKNOWN",
      opportunities: ["UNKNOWN"],
      fit: "UNKNOWN",
      countryCode: "",
      contactName: "  ",
      contactRole: null,
    });

    expect(emptyRes.passed).toBe(false);
    expect(emptyRes.missing).toHaveLength(8);
  });

  it("fails when opportunities is empty or only UNKNOWN", () => {
    expect(
      evaluateResearchGate({ ...validResearchProspect, opportunities: [] }).passed,
    ).toBe(false);
    expect(
      evaluateResearchGate({ ...validResearchProspect, opportunities: ["UNKNOWN"] })
        .passed,
    ).toBe(false);
  });
});

describe("evaluateQualificationGate", () => {
  const validQualifiedProspect: GateInput = {
    industry: "HEALTHCARE",
    businessTypeId: "bt_dentist",
    companySize: "SMALL",
    opportunities: ["OUTDATED_WEBSITE"],
    potentialServices: ["WEBSITE_REDESIGN"],
    fit: "STRONG",
    priority: "HIGH",
    countryCode: "GB",
    contactName: "Dr. Sarah Jones",
    contactRole: "OWNER",
    contactEmail: "sarah@brightsmile.co.uk",
    contactQuality: "VERIFIED",
    contactability: "OK",
    suppressed: false,
  };

  it("passes when research gate and all qualification checks pass", () => {
    const res = evaluateQualificationGate(validQualifiedProspect);
    expect(res.passed).toBe(true);
    expect(res.missing).toEqual([]);
  });

  it("fails when fit is POSSIBLE or POOR", () => {
    const res = evaluateQualificationGate({
      ...validQualifiedProspect,
      fit: "POSSIBLE",
    });
    expect(res.passed).toBe(false);
    expect(res.missing.some((m) => m.toLowerCase().includes("fit"))).toBe(true);
  });

  it("fails when potentialServices is empty, priority is LOW, email missing, bounced, non-OK contactability, or suppressed", () => {
    const res = evaluateQualificationGate({
      ...validQualifiedProspect,
      potentialServices: [],
      priority: "LOW",
      contactEmail: "",
      contactQuality: "BOUNCED",
      contactability: "BOUNCED",
      suppressed: true,
    });
    expect(res.passed).toBe(false);
    expect(res.missing.length).toBeGreaterThanOrEqual(6);
  });
});

describe("evaluateEnrollmentGate", () => {
  const validEnrollProspect: EnrollmentGateInput = {
    stage: "QUALIFIED",
    priority: "HIGH",
    fit: "GOOD",
    contactEmail: "sarah@brightsmile.co.uk",
    contactability: "OK",
    suppressed: false,
    hasActiveEnrollment: false,
  };

  it("passes for QUALIFIED, CONTACTED, and FOLLOW_UP when all criteria met", () => {
    expect(evaluateEnrollmentGate(validEnrollProspect).passed).toBe(true);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, stage: "CONTACTED" }).passed,
    ).toBe(true);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, stage: "FOLLOW_UP" }).passed,
    ).toBe(true);
  });

  it("fails for ineligible stages, LOW/DISQUALIFIED priority, POOR/UNKNOWN fit, missing email, non-OK contactability, suppressed, or active enrollment", () => {
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, stage: "RESEARCHED" }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, stage: "REPLIED" }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, priority: "LOW" }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, priority: "DISQUALIFIED" })
        .passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, fit: "POOR" }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, fit: "UNKNOWN" }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, contactEmail: null }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, contactability: "UNSUBSCRIBED" })
        .passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, suppressed: true }).passed,
    ).toBe(false);
    expect(
      evaluateEnrollmentGate({ ...validEnrollProspect, hasActiveEnrollment: true })
        .passed,
    ).toBe(false);
  });
});

describe("validateOpportunitiesForStage", () => {
  it("allows UNKNOWN alone only while stage is NEW", () => {
    expect(validateOpportunitiesForStage("NEW", ["UNKNOWN"]).valid).toBe(true);
    expect(validateOpportunitiesForStage("RESEARCHED", ["UNKNOWN"]).valid).toBe(false);
  });

  it("rejects UNKNOWN combined with any other opportunity", () => {
    expect(
      validateOpportunitiesForStage("NEW", ["UNKNOWN", "OUTDATED_WEBSITE"]).valid,
    ).toBe(false);
  });

  it("allows multiple non-UNKNOWN opportunities in any stage", () => {
    expect(
      validateOpportunitiesForStage("QUALIFIED", [
        "OUTDATED_WEBSITE",
        "NO_ONLINE_BOOKING",
      ]).valid,
    ).toBe(true);
  });
});

describe("validateStageTransition", () => {
  it("enforces manual transition matrix from TAXONOMY.md §14", () => {
    expect(validateStageTransition("NEW", "RESEARCHED").allowed).toBe(true);
    expect(validateStageTransition("NEW", "QUALIFIED").allowed).toBe(false);
    expect(validateStageTransition("REPLIED", "CONTACTED").allowed).toBe(true);
    expect(validateStageTransition("WON", "LOST", { closedReason: "Cancelled" }).allowed).toBe(false);
    expect(validateStageTransition("WON", "PROPOSAL").allowed).toBe(false);
    expect(validateStageTransition("LOST", "RESEARCHED").allowed).toBe(true);
    expect(validateStageTransition("LOST", "QUALIFIED").allowed).toBe(false);
    expect(validateStageTransition("DISQUALIFIED", "NEW").allowed).toBe(true);
    expect(validateStageTransition("DISQUALIFIED", "RESEARCHED").allowed).toBe(false);
  });

  it("requires closedReason with at least 3 trimmed chars for LOST and DISQUALIFIED", () => {
    expect(validateStageTransition("RESEARCHED", "LOST").allowed).toBe(false);
    expect(
      validateStageTransition("RESEARCHED", "LOST", { closedReason: "  no  " }).allowed,
    ).toBe(false);
    expect(
      validateStageTransition("RESEARCHED", "LOST", { closedReason: "Budget cut" })
        .allowed,
    ).toBe(true);
    expect(
      validateStageTransition("NEW", "DISQUALIFIED", { closedReason: "ab" }).allowed,
    ).toBe(false);
    expect(
      validateStageTransition("NEW", "DISQUALIFIED", { closedReason: "Wrong niche" })
        .allowed,
    ).toBe(true);
  });

  it("restricts system-driven transitions when isSystem is true", () => {
    expect(
      validateStageTransition("QUALIFIED", "CONTACTED", { isSystem: true }).allowed,
    ).toBe(true);
    expect(
      validateStageTransition("CONTACTED", "FOLLOW_UP", { isSystem: true }).allowed,
    ).toBe(true);
    expect(
      validateStageTransition("CONTACTED", "REPLIED", { isSystem: true }).allowed,
    ).toBe(true);
    expect(
      validateStageTransition("FOLLOW_UP", "REPLIED", { isSystem: true }).allowed,
    ).toBe(true);
    expect(
      validateStageTransition("NEW", "RESEARCHED", { isSystem: true }).allowed,
    ).toBe(false);
    expect(
      validateStageTransition("MEETING", "WON", { isSystem: true }).allowed,
    ).toBe(false);
  });
});

describe("computeWorkspaceDailySendCap", () => {
  const now = new Date("2026-12-28T12:00:00Z");

  it("returns 0 when domainVerifiedAt is null", () => {
    expect(computeWorkspaceDailySendCap(100, null, now)).toBe(0);
  });

  it("ramps at 5 * daysSinceDomainVerified capped at workspaceCap", () => {
    const day1 = new Date(now.getTime() - 1 * DAY_MS);
    const day10 = new Date(now.getTime() - 10 * DAY_MS);
    const day25 = new Date(now.getTime() - 25 * DAY_MS);

    expect(computeWorkspaceDailySendCap(100, day1, now)).toBe(5);
    expect(computeWorkspaceDailySendCap(100, day10, now)).toBe(50);
    expect(computeWorkspaceDailySendCap(100, day25, now)).toBe(100);
    expect(computeWorkspaceDailySendCap(3, day1, now)).toBe(3);
  });

  it("handles ISO string dates and same-day verification as day 1", () => {
    const sameDay = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
    expect(computeWorkspaceDailySendCap(50, sameDay, now)).toBe(5);
  });
});

describe("Shared Zod Schemas", () => {
  it("validates core payloads cleanly", () => {
    expect(
      prospectCreateSchema.safeParse({
        companyName: "Bright Smile Dental",
        industry: "HEALTHCARE",
        countryCode: "GB",
      }).success,
    ).toBe(true);

    expect(
      stageTransitionSchema.safeParse({
        to: "LOST",
        closedReason: "Went with competitor",
      }).success,
    ).toBe(true);

    expect(
      offerCreateSchema.safeParse({
        name: "Website Redesign Sprint",
        summary: "Full redesign in 3 weeks",
      }).success,
    ).toBe(true);

    expect(
      sequenceCreateSchema.safeParse({
        name: "Healthcare Website Audit",
      }).success,
    ).toBe(true);

    expect(
      sequenceStepCreateSchema.safeParse({
        stepOrder: 1,
        delayDays: 0,
        subjectTemplate: "Quick thought on {{companyName}}",
        bodyTemplate: "Hi {{contactName}}, ...",
      }).success,
    ).toBe(true);

    expect(
      workspaceSettingsUpdateSchema.safeParse({
        dailySendCap: 50,
        hourlySendCap: 15,
      }).success,
    ).toBe(true);

    expect(
      credentialUpdateSchema.safeParse({
        provider: "resend",
        apiKey: "re_test_1234567890",
      }).success,
    ).toBe(true);

    expect(
      inviteCreateSchema.safeParse({
        email: "alex@outliaz.com",
        role: "MEMBER",
      }).success,
    ).toBe(true);
  });

  it("leaves omitted fields undefined in partial update schemas instead of injecting defaults", () => {
    const prospectPatch = prospectUpdateSchema.parse({ notes: "Updated" });
    expect(prospectPatch).toEqual({ notes: "Updated" });
    expect(prospectPatch.companySize).toBeUndefined();
    expect(prospectPatch.opportunities).toBeUndefined();
    expect(prospectPatch.potentialServices).toBeUndefined();
    expect(prospectPatch.fit).toBeUndefined();
    expect(prospectPatch.priority).toBeUndefined();
    expect(prospectPatch.contactQuality).toBeUndefined();

    const offerPatch = offerUpdateSchema.parse({ name: "Renamed offer" });
    expect(offerPatch).toEqual({ name: "Renamed offer" });
    expect(offerPatch.targetIndustries).toBeUndefined();
    expect(offerPatch.targetServices).toBeUndefined();
    expect(offerPatch.active).toBeUndefined();

    const sequencePatch = sequenceUpdateSchema.parse({ name: "Renamed sequence" });
    expect(sequencePatch).toEqual({ name: "Renamed sequence" });
    expect(sequencePatch.status).toBeUndefined();

    const stepPatch = sequenceStepUpdateSchema.parse({ delayDays: 3 });
    expect(stepPatch).toEqual({ delayDays: 3 });
    expect(stepPatch.channel).toBeUndefined();
  });

  it("still applies defaults on create schemas", () => {
    const prospect = prospectCreateSchema.parse({ companyName: "Acme Ltd" });
    expect(prospect.companySize).toBe("UNKNOWN");
    expect(prospect.opportunities).toEqual(["UNKNOWN"]);
    expect(prospect.potentialServices).toEqual([]);
    expect(prospect.fit).toBe("UNKNOWN");
    expect(prospect.priority).toBe("MEDIUM");
    expect(prospect.contactQuality).toBe("UNKNOWN");

    const offer = offerCreateSchema.parse({ name: "Audit", summary: "Site audit" });
    expect(offer.targetIndustries).toEqual([]);
    expect(offer.targetServices).toEqual([]);
    expect(offer.active).toBe(true);

    const sequence = sequenceCreateSchema.parse({ name: "Outbound" });
    expect(sequence.status).toBe("DRAFT");

    const step = sequenceStepCreateSchema.parse({
      stepOrder: 1,
      delayDays: 0,
      subjectTemplate: "Hello",
      bodyTemplate: "Body",
    });
    expect(step.channel).toBe("EMAIL");
  });

  it("uses human-readable stage labels in rejected transition reasons and avoids prototype lookups in humanLabel", () => {
    const manualReject = validateStageTransition("NEW", "FOLLOW_UP");
    expect(manualReject.allowed).toBe(false);
    expect(manualReject.reason).toBe("Transition from New to Follow-up is not permitted");
    expect(manualReject.reason).not.toContain("_");

    const systemReject = validateStageTransition("FOLLOW_UP", "QUALIFIED", { isSystem: true });
    expect(systemReject.allowed).toBe(false);
    expect(systemReject.reason).toBe("System transition from Follow-up to Qualified is not permitted");
    expect(systemReject.reason).not.toContain("_");

    expect(humanLabel("stage", "toString")).toBe("Tostring");
    expect(humanLabel("opportunity", "constructor")).toBe("Constructor");
    expect(typeof humanLabel("industry", "valueOf")).toBe("string");
  });
});
