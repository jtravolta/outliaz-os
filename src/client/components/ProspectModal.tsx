import { useEffect, useMemo, useState } from "react";
import {
  evaluateEnrollmentGate,
  evaluateQualificationGate,
  evaluateResearchGate,
  suggestServicesForOpportunities,
} from "../../shared/gates";
import {
  COMPANY_SIZES,
  CONTACT_ROLES,
  FITS,
  OPPORTUNITIES,
  POTENTIAL_SERVICES,
  PRIORITIES,
  humanLabel,
  type CompanySize,
  type ContactRole,
  type FitLevel,
  type IndustrySlug,
  type OpportunitySlug,
  type PipelineStage,
  type PotentialServiceSlug,
  type PriorityLevel,
} from "../../shared/taxonomy";
import {
  ApiError,
  prospectsApi,
  sequencesApi,
  type Prospect,
  type ProspectPayload,
  type SequenceSummary,
  type SessionContext,
  type TaxonomyResponse,
  type WorkspaceMember,
} from "../api/client";
import { usePresence } from "../lib/motion";

export interface ProspectModalProps {
  open: boolean;
  prospect: Prospect | null;
  session: SessionContext;
  members: WorkspaceMember[];
  taxonomy: TaxonomyResponse | null;
  sequences: SequenceSummary[];
  onClose: () => void;
  onSaved: (prospect: Prospect, opts?: { keepOpen?: boolean }) => void;
  onToast: (message: string) => void;
}

interface DraftState {
  businessName: string;
  website: string;
  industrySlug: IndustrySlug | "";
  businessTypeId: string;
  companySize: CompanySize;
  countryCode: string;
  city: string;
  opportunities: OpportunitySlug[];
  services: PotentialServiceSlug[];
  researchNote: string;
  fit: FitLevel;
  priority: PriorityLevel;
  contactName: string;
  contactRole: ContactRole | "";
  contactEmail: string;
  contactPhone: string;
  ownerUserId: string;
}

function buildDraft(
  prospect: Prospect | null,
  defaultOwnerId: string,
): DraftState {
  if (!prospect) {
    return {
      businessName: "",
      website: "",
      industrySlug: "",
      businessTypeId: "",
      companySize: "UNKNOWN",
      countryCode: "",
      city: "",
      opportunities: [],
      services: [],
      researchNote: "",
      fit: "UNKNOWN",
      priority: "MEDIUM",
      contactName: "",
      contactRole: "",
      contactEmail: "",
      contactPhone: "",
      ownerUserId: defaultOwnerId,
    };
  }

  return {
    businessName: prospect.businessName,
    website: prospect.website ?? prospect.domainNormalized ?? "",
    industrySlug: prospect.industrySlug ?? "",
    businessTypeId: prospect.businessTypeId ?? "",
    companySize: prospect.companySize ?? "UNKNOWN",
    countryCode: prospect.countryCode ?? "",
    city: prospect.city ?? "",
    opportunities: prospect.opportunities ?? [],
    services: prospect.services ?? [],
    researchNote: prospect.researchNote ?? "",
    fit: prospect.fit ?? "UNKNOWN",
    priority: prospect.priority ?? "MEDIUM",
    contactName: prospect.contactName ?? "",
    contactRole: prospect.contactRole ?? "",
    contactEmail: prospect.contactEmail ?? "",
    contactPhone: prospect.contactPhone ?? "",
    ownerUserId: prospect.ownerUserId ?? "",
  };
}

function getStageDotColor(stage: PipelineStage): string {
  if (stage === "QUALIFIED" || stage === "WON") return "var(--ok)";
  if (stage === "REPLIED") return "var(--accent)";
  if (stage === "MEETING" || stage === "PROPOSAL") return "var(--info)";
  if (stage === "FOLLOW_UP") return "var(--warn)";
  if (stage === "DISQUALIFIED" || stage === "LOST") return "var(--danger)";
  return "var(--text-muted)";
}

const SELECTABLE_OPPORTUNITIES: OpportunitySlug[] = OPPORTUNITIES.filter(
  (o) => o !== "UNKNOWN",
);

export function ProspectModal({
  open,
  prospect,
  session,
  members,
  taxonomy,
  sequences,
  onClose,
  onSaved,
  onToast,
}: ProspectModalProps) {
  const { mounted, phase } = usePresence(open, 220);
  const [draft, setDraft] = useState<DraftState>(() =>
    buildDraft(prospect, session.userId),
  );
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [stageBusy, setStageBusy] = useState(false);
  const [enrolling, setEnrolling] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [gateMissing, setGateMissing] = useState<string[]>([]);
  const [showOverride, setShowOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [selectedSequenceId, setSelectedSequenceId] = useState("");

  const activeSequences = useMemo(
    () => sequences.filter((s) => s.status === "ACTIVE"),
    [sequences],
  );

  const prospectId = prospect?.id ?? null;

  useEffect(() => {
    if (!open) return;
    setDraft(buildDraft(prospect, session.userId));
    setErrorMsg(null);
    setGateMissing([]);
    setShowOverride(false);
    setOverrideReason("");
    // Key strictly on open + prospectId so background hydration or sequence list
    // updates never overwrite in-progress form edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, prospectId]);

  useEffect(() => {
    if (!open) return;
    setSelectedSequenceId((prev) =>
      prev && activeSequences.some((s) => s.id === prev)
        ? prev
        : (activeSequences[0]?.id ?? ""),
    );
  }, [open, activeSequences]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === "ACTIVE"),
    [members],
  );

  const availableBusinessTypes = useMemo(() => {
    if (!taxonomy || !draft.industrySlug) return [];
    return taxonomy.grouped[draft.industrySlug] ?? [];
  }, [taxonomy, draft.industrySlug]);

  const currentStage: PipelineStage = prospect?.stage ?? "NEW";

  const liveResearchGate = useMemo(
    () =>
      evaluateResearchGate({
        industry: draft.industrySlug || null,
        businessTypeId: draft.businessTypeId || null,
        companySize: draft.companySize,
        opportunities: draft.opportunities,
        potentialServices: draft.services,
        fit: draft.fit,
        priority: draft.priority,
        countryCode: draft.countryCode || null,
        contactName: draft.contactName || null,
        contactRole: draft.contactRole || null,
        contactEmail: draft.contactEmail || null,
        contactQuality: prospect?.contactQuality ?? "UNKNOWN",
        contactability: prospect?.contactability ?? "OK",
      }),
    [draft, prospect],
  );

  const liveQualificationGate = useMemo(
    () =>
      evaluateQualificationGate({
        industry: draft.industrySlug || null,
        businessTypeId: draft.businessTypeId || null,
        companySize: draft.companySize,
        opportunities: draft.opportunities,
        potentialServices: draft.services,
        fit: draft.fit,
        priority: draft.priority,
        countryCode: draft.countryCode || null,
        contactName: draft.contactName || null,
        contactRole: draft.contactRole || null,
        contactEmail: draft.contactEmail || null,
        contactQuality: prospect?.contactQuality ?? "UNKNOWN",
        contactability: prospect?.contactability ?? "OK",
      }),
    [draft, prospect],
  );

  const liveEnrollmentGate = useMemo(
    () =>
      evaluateEnrollmentGate({
        stage: currentStage,
        priority: draft.priority,
        fit: draft.fit,
        contactEmail: draft.contactEmail || null,
        contactability: prospect?.contactability ?? "OK",
        hasActiveEnrollment: Boolean(prospect?.activeEnrollment),
      }),
    [currentStage, draft, prospect],
  );

  if (!mounted) return null;

  const canOverride = session.role === "OWNER" || session.role === "ADMIN";
  const isNew = !prospect;

  function buildPayload(): ProspectPayload {
    return {
      businessName: draft.businessName.trim(),
      website: draft.website.trim() || null,
      industrySlug: (draft.industrySlug || null) as IndustrySlug | null,
      businessTypeId: draft.businessTypeId || null,
      companySize: draft.companySize,
      countryCode: draft.countryCode.trim().toUpperCase() || null,
      city: draft.city.trim() || null,
      opportunities: draft.opportunities,
      services: draft.services,
      researchNote: draft.researchNote.trim() || null,
      fit: draft.fit,
      priority: draft.priority,
      contactName: draft.contactName.trim() || null,
      contactRole: (draft.contactRole || null) as ContactRole | null,
      contactEmail: draft.contactEmail.trim() || null,
      contactPhone: draft.contactPhone.trim() || null,
      ownerUserId: draft.ownerUserId || null,
    };
  }

  async function persistDraft(): Promise<Prospect | null> {
    if (!draft.businessName.trim()) {
      setErrorMsg("Company name is required.");
      setGateMissing([]);
      return null;
    }

    setErrorMsg(null);
    setGateMissing([]);
    const payload = buildPayload();

    if (!prospect) {
      const res = await prospectsApi.create(payload);
      onSaved(res.prospect, { keepOpen: true });
      return res.prospect;
    }

    const res = await prospectsApi.update(prospect.id, payload);
    onSaved(res.prospect, { keepOpen: true });
    return res.prospect;
  }

  async function handleSave() {
    setSaving(true);
    try {
      const saved = await persistDraft();
      if (saved) {
        onToast(
          isNew
            ? `Added ${saved.businessName}`
            : `Saved changes to ${saved.businessName}`,
        );
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
        setGateMissing(err.missing ?? []);
      } else {
        setErrorMsg("Unable to save prospect.");
      }
    } finally {
      setSaving(false);
    }
  }

  function handleToggleOpportunity(slug: OpportunitySlug) {
    setDraft((prev) => {
      const exists = prev.opportunities.includes(slug);
      const next = exists
        ? prev.opportunities.filter((o) => o !== slug)
        : [...prev.opportunities.filter((o) => o !== "UNKNOWN"), slug];
      return { ...prev, opportunities: next };
    });
  }

  function handleToggleService(slug: PotentialServiceSlug) {
    setDraft((prev) => {
      const exists = prev.services.includes(slug);
      const next = exists
        ? prev.services.filter((s) => s !== slug)
        : [...prev.services, slug];
      return { ...prev, services: next };
    });
  }

  async function handleSuggestServices() {
    setErrorMsg(null);
    setGateMissing([]);

    if (draft.opportunities.length === 0) {
      setErrorMsg("Select at least one observed opportunity first.");
      return;
    }

    if (!prospect) {
      const suggested = suggestServicesForOpportunities(draft.opportunities);
      setDraft((prev) => ({
        ...prev,
        services: Array.from(new Set([...prev.services, ...suggested])),
      }));
      onToast(
        suggested.length > 0
          ? `Suggested ${suggested.length} matching ${suggested.length === 1 ? "service" : "services"}`
          : "No additional services mapped",
      );
      return;
    }

    setSuggesting(true);
    try {
      // Persist current opportunities first so server suggestion uses latest chips
      await prospectsApi.update(prospect.id, {
        opportunities: draft.opportunities,
      });
      const res = await prospectsApi.suggestServices(prospect.id);
      const refreshed = await prospectsApi.get(prospect.id);
      setDraft((prev) => ({
        ...prev,
        services: res.services,
      }));
      onSaved(refreshed.prospect, { keepOpen: true });
      onToast(
        res.suggested.length > 0
          ? `Suggested ${res.suggested.length} matching ${res.suggested.length === 1 ? "service" : "services"}`
          : "Recommended services updated",
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Could not suggest services.",
      );
    } finally {
      setSuggesting(false);
    }
  }

  async function handleStagePromote(
    target: "RESEARCHED" | "QUALIFIED",
    withOverride = false,
  ) {
    setStageBusy(true);
    setErrorMsg(null);
    setGateMissing([]);
    try {
      const saved = await persistDraft();
      if (!saved) return;

      const res = await prospectsApi.transitionStage(saved.id, {
        to: target,
        overrideReason: withOverride ? overrideReason.trim() : undefined,
      });
      onSaved(res.prospect, { keepOpen: true });
      setShowOverride(false);
      setOverrideReason("");
      onToast(
        `${res.prospect.businessName} moved to ${humanLabel("stage", res.prospect.stage)}`,
      );
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
        setGateMissing(err.missing ?? []);
        if (
          target === "QUALIFIED" &&
          err.status === 422 &&
          canOverride &&
          (prospect?.stage === "RESEARCHED" || currentStage === "RESEARCHED")
        ) {
          setShowOverride(true);
        }
      } else {
        setErrorMsg("Unable to update stage.");
      }
    } finally {
      setStageBusy(false);
    }
  }

  async function handleEnroll() {
    if (!prospect) {
      setErrorMsg("Save and qualify this prospect before enrolling.");
      return;
    }
    if (!selectedSequenceId) {
      setErrorMsg("Create and activate a sequence before enrolling prospects.");
      return;
    }

    setEnrolling(true);
    setErrorMsg(null);
    setGateMissing([]);
    try {
      await sequencesApi.enroll(selectedSequenceId, prospect.id);
      const refreshed = await prospectsApi.get(prospect.id);
      onSaved(refreshed.prospect, { keepOpen: true });
      onToast(`Enrolled ${prospect.businessName} in sequence`);
    } catch (err) {
      if (err instanceof ApiError) {
        setErrorMsg(err.message);
        setGateMissing(err.missing ?? []);
      } else {
        setErrorMsg("Unable to enroll prospect.");
      }
    } finally {
      setEnrolling(false);
    }
  }

  const headerSubtitleParts = [
    draft.industrySlug ? humanLabel("industry", draft.industrySlug) : null,
    draft.companySize !== "UNKNOWN"
      ? humanLabel("companySize", draft.companySize)
      : null,
    draft.website || prospect?.domainNormalized || null,
    [draft.city, draft.countryCode].filter(Boolean).join(", ") || null,
  ].filter(Boolean);

  return (
    <div
      className="modal-backdrop"
      data-state={phase}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="detailModal"
        className="detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label={isNew ? "New prospect" : `${prospect.businessName} details`}
      >
        <div className="modal-header">
          <div>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <h2
                style={{
                  margin: 0,
                  fontSize: "22px",
                  fontWeight: 600,
                  letterSpacing: "-0.02em",
                }}
              >
                {draft.businessName.trim() || "New prospect"}
              </h2>
              <span className="stage-badge" data-testid="modal-stage-badge">
                <span
                  className="status-dot"
                  style={{ background: getStageDotColor(currentStage) }}
                  aria-hidden="true"
                />
                {humanLabel("stage", currentStage)}
              </span>
            </div>
            <div
              style={{
                fontSize: "13.5px",
                color: "var(--text-muted)",
                marginTop: "6px",
              }}
            >
              {headerSubtitleParts.length > 0
                ? headerSubtitleParts.join(" · ")
                : "Add company details, observed opportunities, and a decision-maker contact."}
            </div>
          </div>

          <button
            type="button"
            className="close-btn"
            onClick={onClose}
            aria-label="Close modal"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>

        <div className="modal-body">
          {/* Left Column: Company Profile, Opportunities, Services, Notes */}
          <div className="modal-col">
            <div className="well" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div className="field-grid-2">
                <div>
                  <label htmlFor="prospect-name" className="field-sublabel">
                    Company name
                  </label>
                  <input
                    id="prospect-name"
                    type="text"
                    className="input input-sm"
                    placeholder="e.g. Harper & Vale Dental"
                    value={draft.businessName}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        businessName: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label htmlFor="prospect-website" className="field-sublabel">
                    Website or domain
                  </label>
                  <input
                    id="prospect-website"
                    type="text"
                    className="input input-sm"
                    placeholder="https://example.co.uk"
                    value={draft.website}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, website: e.target.value }))
                    }
                  />
                </div>
              </div>

              <div className="field-grid-2">
                <div>
                  <label htmlFor="prospect-industry" className="field-sublabel">
                    Industry
                  </label>
                  <select
                    id="prospect-industry"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.industrySlug}
                    onChange={(e) => {
                      const nextIndustry = e.target.value as IndustrySlug | "";
                      setDraft((prev) => ({
                        ...prev,
                        industrySlug: nextIndustry,
                        businessTypeId: "",
                      }));
                    }}
                  >
                    <option value="">Select industry…</option>
                    {(taxonomy?.industries ?? []).map((ind) => (
                      <option key={ind.slug} value={ind.slug}>
                        {ind.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="prospect-business-type"
                    className="field-sublabel"
                  >
                    Business type
                  </label>
                  <select
                    id="prospect-business-type"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.businessTypeId}
                    disabled={!draft.industrySlug}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        businessTypeId: e.target.value,
                      }))
                    }
                  >
                    <option value="">
                      {draft.industrySlug
                        ? "Select business type…"
                        : "Choose industry first"}
                    </option>
                    {availableBusinessTypes.map((bt) => (
                      <option key={bt.id} value={bt.id}>
                        {bt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="field-grid-2">
                <div>
                  <label htmlFor="prospect-size" className="field-sublabel">
                    Company size
                  </label>
                  <select
                    id="prospect-size"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.companySize}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        companySize: e.target.value as CompanySize,
                      }))
                    }
                  >
                    {COMPANY_SIZES.map((sz) => (
                      <option key={sz} value={sz}>
                        {humanLabel("companySize", sz)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field-grid-2" style={{ gap: "8px" }}>
                  <div>
                    <label
                      htmlFor="prospect-country"
                      className="field-sublabel"
                    >
                      Country
                    </label>
                    <input
                      id="prospect-country"
                      type="text"
                      className="input input-sm"
                      placeholder="GB"
                      maxLength={4}
                      value={draft.countryCode}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          countryCode: e.target.value,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <label htmlFor="prospect-city" className="field-sublabel">
                      City
                    </label>
                    <input
                      id="prospect-city"
                      type="text"
                      className="input input-sm"
                      placeholder="London"
                      value={draft.city}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, city: e.target.value }))
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <div className="field-label">
                <span>Observed opportunities</span>
                <button
                  type="button"
                  onClick={handleSuggestServices}
                  disabled={suggesting}
                  style={{
                    fontSize: "13px",
                    color: "var(--accent)",
                    fontWeight: 600,
                  }}
                >
                  {suggesting ? "Suggesting…" : "Suggest services →"}
                </button>
              </div>
              <div className="chip-group">
                {SELECTABLE_OPPORTUNITIES.map((slug) => {
                  const active = draft.opportunities.includes(slug);
                  return (
                    <button
                      key={slug}
                      type="button"
                      className={`chip${active ? " active" : ""}`}
                      aria-pressed={active}
                      onClick={() => handleToggleOpportunity(slug)}
                    >
                      {humanLabel("opportunity", slug)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="field-label">
                <span>Recommended services</span>
              </div>
              <div className="chip-group">
                {POTENTIAL_SERVICES.map((slug) => {
                  const active = draft.services.includes(slug);
                  return (
                    <button
                      key={slug}
                      type="button"
                      className={`chip${active ? " active" : ""}`}
                      aria-pressed={active}
                      onClick={() => handleToggleService(slug)}
                    >
                      {humanLabel("potentialService", slug)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label htmlFor="prospect-note" className="field-label">
                <span>Research note</span>
              </label>
              <textarea
                id="prospect-note"
                rows={3}
                className="textarea"
                placeholder="Write what you observed on their site or enquiry flow before qualifying..."
                value={draft.researchNote}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    researchNote: e.target.value,
                  }))
                }
              />
            </div>
          </div>

          {/* Right Column: Live Gates, Decision Maker, Fit/Priority, Enrollment */}
          <div className="modal-col">
            <div>
              <div className="field-label">
                <span>Outreach readiness</span>
                <span
                  style={{
                    fontSize: "12.5px",
                    color: liveQualificationGate.passed
                      ? "var(--ok)"
                      : "var(--warn)",
                  }}
                >
                  {liveQualificationGate.passed
                    ? "Ready to qualify"
                    : "Checks pending"}
                </span>
              </div>

              <div className="well">
                <div className="gate-item">
                  <div>
                    <div>Research complete</div>
                    {!liveResearchGate.passed ? (
                      <ul className="gate-missing-list">
                        {liveResearchGate.missing.slice(0, 3).map((m) => (
                          <li key={m}>{m}</li>
                        ))}
                        {liveResearchGate.missing.length > 3 ? (
                          <li>
                            +{liveResearchGate.missing.length - 3} more required
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                  <span
                    style={{
                      color: liveResearchGate.passed
                        ? "var(--ok)"
                        : "var(--text-muted)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {liveResearchGate.passed
                      ? "Passed"
                      : `${liveResearchGate.missing.length} missing`}
                  </span>
                </div>

                <div className="gate-item">
                  <div>
                    <div>Qualified for outreach</div>
                    {!liveQualificationGate.passed ? (
                      <ul className="gate-missing-list">
                        {liveQualificationGate.missing.slice(0, 3).map((m) => (
                          <li key={m}>{m}</li>
                        ))}
                        {liveQualificationGate.missing.length > 3 ? (
                          <li>
                            +{liveQualificationGate.missing.length - 3} more
                            required
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                  <span
                    style={{
                      color: liveQualificationGate.passed
                        ? "var(--ok)"
                        : "var(--text-muted)",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {liveQualificationGate.passed
                      ? "Passed"
                      : `${liveQualificationGate.missing.length} missing`}
                  </span>
                </div>
              </div>

              <div
                style={{
                  display: "flex",
                  gap: "10px",
                  marginTop: "12px",
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ flex: 1 }}
                  disabled={stageBusy || currentStage !== "NEW"}
                  onClick={() => handleStagePromote("RESEARCHED")}
                >
                  Mark researched
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ flex: 1 }}
                  disabled={
                    stageBusy ||
                    (currentStage !== "NEW" && currentStage !== "RESEARCHED")
                  }
                  onClick={() => handleStagePromote("QUALIFIED")}
                >
                  Mark qualified
                </button>
              </div>

              {errorMsg ? (
                <div
                  className="inline-alert"
                  role="alert"
                  style={{ marginTop: "12px" }}
                >
                  <div style={{ fontWeight: 600 }}>{errorMsg}</div>
                  {gateMissing.length > 0 ? (
                    <ul
                      className="gate-missing-list"
                      style={{ color: "var(--danger-text)" }}
                    >
                      {gateMissing.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {showOverride && canOverride ? (
                <div
                  className="well"
                  style={{
                    marginTop: "12px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <label htmlFor="override-reason" className="field-sublabel">
                    Owner/Admin override reason (min 10 characters)
                  </label>
                  <input
                    id="override-reason"
                    type="text"
                    className="input input-sm"
                    placeholder="Explain why this account should qualify now..."
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={stageBusy || overrideReason.trim().length < 10}
                    onClick={() => handleStagePromote("QUALIFIED", true)}
                  >
                    Override &amp; mark qualified
                  </button>
                </div>
              ) : null}
            </div>

            <div>
              <div className="field-label">
                <span>Decision maker &amp; seat</span>
              </div>
              <div
                className="well"
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <div>
                  <label htmlFor="contact-name" className="field-sublabel">
                    Contact name
                  </label>
                  <input
                    id="contact-name"
                    type="text"
                    className="input input-sm"
                    placeholder="e.g. Dr. Claire Harper"
                    value={draft.contactName}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        contactName: e.target.value,
                      }))
                    }
                  />
                </div>

                <div>
                  <label htmlFor="contact-role" className="field-sublabel">
                    Role
                  </label>
                  <select
                    id="contact-role"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.contactRole}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        contactRole: e.target.value as ContactRole | "",
                      }))
                    }
                  >
                    <option value="">Select role…</option>
                    {CONTACT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {humanLabel("contactRole", role)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="contact-email" className="field-sublabel">
                    Email address
                  </label>
                  <input
                    id="contact-email"
                    type="email"
                    className="input input-sm"
                    placeholder="claire@example.co.uk"
                    value={draft.contactEmail}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        contactEmail: e.target.value,
                      }))
                    }
                  />
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "12px",
                    paddingTop: "10px",
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  <label
                    htmlFor="assigned-seat"
                    style={{ fontSize: "13px", color: "var(--text-secondary)" }}
                  >
                    Assigned seat
                  </label>
                  <select
                    id="assigned-seat"
                    className="select select-sm"
                    value={draft.ownerUserId}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        ownerUserId: e.target.value,
                      }))
                    }
                  >
                    <option value="">Unassigned</option>
                    {activeMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name || m.email}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div>
              <div className="field-label">
                <span>Fit &amp; priority</span>
              </div>
              <div className="well field-grid-2">
                <div>
                  <label htmlFor="prospect-fit" className="field-sublabel">
                    Fit rating
                  </label>
                  <select
                    id="prospect-fit"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.fit}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        fit: e.target.value as FitLevel,
                      }))
                    }
                  >
                    {FITS.map((f) => (
                      <option key={f} value={f}>
                        {humanLabel("fit", f)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="prospect-priority" className="field-sublabel">
                    Priority
                  </label>
                  <select
                    id="prospect-priority"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={draft.priority}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        priority: e.target.value as PriorityLevel,
                      }))
                    }
                  >
                    {PRIORITIES.filter(
                      (p) => !isNew || p !== "DISQUALIFIED",
                    ).map((p) => (
                      <option key={p} value={p}>
                        {humanLabel("priority", p)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", color: "var(--text-muted)" }}>
              Fit:{" "}
              <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                {humanLabel("fit", draft.fit)}
              </strong>{" "}
              · Priority:{" "}
              <strong style={{ color: "var(--text-primary)", fontWeight: 600 }}>
                {humanLabel("priority", draft.priority)}
              </strong>
            </span>
            {prospect && activeSequences.length > 0 ? (
              <select
                aria-label="Choose sequence"
                className="select select-sm"
                value={selectedSequenceId}
                onChange={(e) => setSelectedSequenceId(e.target.value)}
              >
                {activeSequences.map((seq) => (
                  <option key={seq.id} value={seq.id}>
                    {seq.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>

          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={onClose}
              className="btn btn-secondary btn-sm"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn btn-primary btn-sm"
            >
              {saving
                ? "Saving…"
                : isNew
                  ? "Create prospect"
                  : "Save changes"}
            </button>
            {prospect ? (
              <button
                type="button"
                onClick={handleEnroll}
                disabled={enrolling || !selectedSequenceId}
                className={`btn btn-sm ${liveEnrollmentGate.passed ? "btn-accent" : "btn-secondary"}`}
              >
                {enrolling ? "Enrolling…" : "Enroll in sequence"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
