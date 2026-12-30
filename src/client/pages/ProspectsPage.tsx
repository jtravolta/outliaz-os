import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  STAGES,
  humanLabel,
  type PipelineStage,
} from "../../shared/taxonomy";
import {
  prospectsApi,
  type Prospect,
  type ProspectsMetrics,
  type SequenceSummary,
  type SessionContext,
  type TaxonomyResponse,
  type WorkspaceMember,
} from "../api/client";
import { ProspectModal } from "../components/ProspectModal";

export interface ProspectsPageProps {
  session: SessionContext;
  members: WorkspaceMember[];
  taxonomy: TaxonomyResponse | null;
  sequences: SequenceSummary[];
  unreadCount: number;
  createModalSignal: number;
  onNavigateSourcing: () => void;
  onToast: (message: string) => void;
}

const DEFAULT_STAGE_COUNTS: Record<PipelineStage, number> = Object.fromEntries(
  STAGES.map((s) => [s, 0]),
) as Record<PipelineStage, number>;

const DEFAULT_METRICS: ProspectsMetrics = {
  total: 0,
  readyToResearch: 0,
  readyToQualify: 0,
  readyToEnroll: 0,
  activeOutreach: 0,
};

function getStageDot(stage: PipelineStage): string {
  if (stage === "QUALIFIED" || stage === "WON") return "var(--ok)";
  if (stage === "REPLIED") return "var(--accent)";
  if (stage === "MEETING" || stage === "PROPOSAL") return "var(--info)";
  if (stage === "FOLLOW_UP") return "var(--warn)";
  if (stage === "DISQUALIFIED" || stage === "LOST") return "var(--danger)";
  return "var(--text-muted)";
}

function getNextStepText(prospect: Prospect): string {
  if (prospect.stage === "DISQUALIFIED") return "Archived";
  if (prospect.stage === "LOST") return "Closed lost";
  if (prospect.stage === "WON") return "Client won";
  if (prospect.stage === "REPLIED") return "Reply waiting in inbox";
  if (prospect.stage === "MEETING") return "Discovery meeting scheduled";
  if (prospect.stage === "PROPOSAL") return "Proposal in review";
  if (prospect.stage === "CONTACTED" || prospect.stage === "FOLLOW_UP") {
    return prospect.activeEnrollment ? "Active in sequence" : "Follow-up pending";
  }
  if (prospect.stage === "QUALIFIED") {
    return prospect.gates.enrollment.passed
      ? "Enroll in sequence"
      : prospect.gates.enrollment.missing[0] ?? "Check outreach readiness";
  }
  if (prospect.stage === "RESEARCHED") {
    return prospect.gates.qualification.passed
      ? "Ready to qualify"
      : prospect.gates.qualification.missing[0] ?? "Complete qualification";
  }
  return prospect.gates.research.passed
    ? "Ready to mark researched"
    : prospect.gates.research.missing[0] ?? "Review website & add notes";
}

function getReadinessSummary(prospect: Prospect): string {
  if (prospect.stage === "DISQUALIFIED" || prospect.stage === "LOST") {
    return "Archived";
  }
  if (prospect.gates.qualification.passed) {
    return "Ready for outreach";
  }
  if (prospect.stage === "NEW" && !prospect.gates.research.passed) {
    return prospect.gates.research.missing[0] ?? "Needs research";
  }
  return prospect.gates.qualification.missing[0] ?? "Checks pending";
}

export function ProspectsPage({
  session,
  members,
  taxonomy,
  sequences,
  unreadCount,
  createModalSignal,
  onNavigateSourcing,
  onToast,
}: ProspectsPageProps) {
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [stageCounts, setStageCounts] =
    useState<Record<PipelineStage, number>>(DEFAULT_STAGE_COUNTS);
  const [metrics, setMetrics] = useState<ProspectsMetrics>(DEFAULT_METRICS);
  const [loading, setLoading] = useState(true);

  const [activeStage, setActiveStage] = useState<PipelineStage | "ALL">("ALL");
  const [search, setSearch] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("ALL");
  const [readinessFilter, setReadinessFilter] = useState("ALL");

  const [modalOpen, setModalOpen] = useState(false);
  const [selectedProspect, setSelectedProspect] = useState<Prospect | null>(
    null,
  );

  const searchInputRef = useRef<HTMLInputElement>(null);

  const businessTypeLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const bt of taxonomy?.businessTypes ?? []) {
      map.set(bt.id, bt.label);
    }
    return map;
  }, [taxonomy]);

  const loadProspects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await prospectsApi.list({
        stage: activeStage,
        search: search.trim() || undefined,
        ownerId: ownerFilter,
        readiness: readinessFilter,
      });
      setProspects(res.prospects);
      setStageCounts(res.stageCounts);
      setMetrics(res.metrics);
    } catch {
      onToast("Could not load prospects.");
    } finally {
      setLoading(false);
    }
  }, [activeStage, search, ownerFilter, readinessFilter, onToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadProspects();
    }, search ? 150 : 0);
    return () => clearTimeout(timer);
  }, [loadProspects, search]);

  useEffect(() => {
    if (createModalSignal > 0) {
      setSelectedProspect(null);
      setModalOpen(true);
    }
  }, [createModalSignal]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (e.key === "/" && !inInput && !modalOpen) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === "ACTIVE"),
    [members],
  );

  const activePipelineCount = useMemo(() => {
    return (
      metrics.total -
      (stageCounts.WON ?? 0) -
      (stageCounts.LOST ?? 0) -
      (stageCounts.DISQUALIFIED ?? 0)
    );
  }, [metrics.total, stageCounts]);

  const lateStageCount =
    (stageCounts.MEETING ?? 0) +
    (stageCounts.PROPOSAL ?? 0) +
    (stageCounts.WON ?? 0);

  const modalRequestIdRef = useRef(0);

  function openNewModal() {
    modalRequestIdRef.current += 1;
    setSelectedProspect(null);
    setModalOpen(true);
  }

  async function openProspectModal(p: Prospect) {
    const requestId = ++modalRequestIdRef.current;
    setSelectedProspect(p);
    setModalOpen(true);
    try {
      const res = await prospectsApi.get(p.id);
      if (modalRequestIdRef.current !== requestId) return;
      setSelectedProspect(res.prospect);
    } catch {
      // Keep the list-hydrated prospect open if detail fetch fails
    }
  }

  function handleResetFilters() {
    setActiveStage("ALL");
    setSearch("");
    setOwnerFilter("ALL");
    setReadinessFilter("ALL");
  }

  function handleModalSaved(
    saved: Prospect,
    opts?: { keepOpen?: boolean },
  ) {
    setSelectedProspect(opts?.keepOpen ? saved : null);
    if (!opts?.keepOpen) {
      setModalOpen(false);
    }
    void loadProspects();
  }

  const visibleStages = STAGES.filter(
    (s) =>
      stageCounts[s] > 0 ||
      s === "NEW" ||
      s === "RESEARCHED" ||
      s === "QUALIFIED" ||
      s === "CONTACTED" ||
      s === "REPLIED",
  );

  return (
    <section
      id="view-prospects"
      style={{ display: "flex", flexDirection: "column", gap: "32px" }}
    >
      {/* Page Header */}
      <div className="page-head">
        <div>
          <h1>Prospects</h1>
          <p>
            Research accounts, verify fit before outreach, and move qualified
            companies into sequences.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            id="importListBtn"
            onClick={onNavigateSourcing}
            className="btn btn-secondary"
          >
            Import list
          </button>
          <button
            type="button"
            id="addProspectBtn"
            onClick={openNewModal}
            className="btn btn-accent"
          >
            + New prospect
          </button>
        </div>
      </div>

      {/* Calm 4-Metric Strip */}
      <div className="metrics-grid">
        <div className="metric-card">
          <span className="metric-label">Active pipeline</span>
          <span className="metric-value tabular">
            {Math.max(activePipelineCount, 0)}
          </span>
          <span className="metric-sub tabular">
            Across {Math.max(activeMembers.length, 1)}{" "}
            {activeMembers.length === 1 ? "team seat" : "team seats"}
          </span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Ready for outreach</span>
          <span className="metric-value tabular">{metrics.readyToEnroll}</span>
          <span className="metric-sub">Passed research &amp; fit checks</span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Replies waiting</span>
          <span
            className="metric-value tabular"
            style={unreadCount > 0 ? { color: "var(--accent)" } : undefined}
          >
            {unreadCount}
          </span>
          <span className="metric-sub">Follow-ups auto-paused</span>
        </div>

        <div className="metric-card">
          <span className="metric-label">Meetings &amp; proposals</span>
          <span className="metric-value tabular">{lateStageCount}</span>
          <span className="metric-sub">Active late-stage opportunities</span>
        </div>
      </div>

      {/* Stage Filter Pills & Toolbar */}
      <div className="filter-block">
        <div
          id="stageStrip"
          className="stage-strip"
          role="group"
          aria-label="Filter by pipeline stage"
        >
          <button
            type="button"
            className={`stage-pill${activeStage === "ALL" ? " active" : ""}`}
            aria-pressed={activeStage === "ALL"}
            onClick={() => setActiveStage("ALL")}
          >
            <span>All</span>
            <span className="tabular" style={{ opacity: 0.72, fontSize: "12px" }}>
              {metrics.total}
            </span>
          </button>
          {visibleStages.map((stage) => {
            const isActive = activeStage === stage;
            return (
              <button
                key={stage}
                type="button"
                className={`stage-pill${isActive ? " active" : ""}`}
                aria-pressed={isActive}
                onClick={() => setActiveStage(stage)}
              >
                <span>{humanLabel("stage", stage)}</span>
                <span
                  className="tabular"
                  style={{ opacity: isActive ? 0.78 : 0.62, fontSize: "12px" }}
                >
                  {stageCounts[stage] ?? 0}
                </span>
              </button>
            );
          })}
        </div>

        <div className="toolbar">
          <div className="toolbar-left">
            <div className="search-wrap">
              <input
                ref={searchInputRef}
                id="searchInput"
                type="text"
                aria-label="Search prospects"
                className="input"
                placeholder="Search company, domain, or contact..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <span className="kbd" aria-hidden="true">
                /
              </span>
            </div>

            <select
              id="ownerFilter"
              aria-label="Filter by team member"
              className="select"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
            >
              <option value="ALL">All team members</option>
              {activeMembers.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                </option>
              ))}
            </select>

            <select
              id="readinessFilter"
              aria-label="Filter by readiness state"
              className="select"
              value={readinessFilter}
              onChange={(e) => setReadinessFilter(e.target.value)}
            >
              <option value="ALL">All readiness states</option>
              <option value="READY">Ready for outreach</option>
              <option value="NEEDS_WORK">Needs research or contact</option>
            </select>

            <button
              type="button"
              onClick={handleResetFilters}
              className="btn-ghost"
            >
              Reset
            </button>
          </div>

          <span
            id="listCount"
            className="tabular"
            style={{ fontSize: "13.5px", color: "var(--text-muted)" }}
          >
            {prospects.length}{" "}
            {prospects.length === 1 ? "company" : "companies"}
          </span>
        </div>
      </div>

      {/* Spacious 4-Column Prospect Table */}
      <div className="surface-card">
        {loading && prospects.length === 0 ? (
          <div className="empty-state">
            <p>Loading prospects…</p>
          </div>
        ) : prospects.length === 0 ? (
          <div className="empty-state">
            <h2>No prospects yet</h2>
            <p>
              Add your first company manually or import a list to begin
              researching accounts and verifying outreach readiness.
            </p>
            <div className="actions" style={{ marginTop: "8px" }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onNavigateSourcing}
              >
                Import list
              </button>
              <button
                type="button"
                className="btn btn-accent"
                onClick={openNewModal}
              >
                + New prospect
              </button>
            </div>
          </div>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">Company</th>
                  <th scope="col">Business &amp; Fit</th>
                  <th scope="col">Stage &amp; Readiness</th>
                  <th scope="col">Owner &amp; Next Step</th>
                </tr>
              </thead>
              <tbody>
                {prospects.map((p) => {
                  const businessLabel =
                    (p.businessTypeId &&
                      businessTypeLabelById.get(p.businessTypeId)) ||
                    (p.industrySlug
                      ? humanLabel("industry", p.industrySlug)
                      : "Unclassified");
                  const locationText = [p.city, p.countryCode]
                    .filter(Boolean)
                    .join(", ");
                  const domainOrSite = p.domainNormalized || p.website || "";

                  return (
                    <tr
                      key={p.id}
                      tabIndex={0}
                      onClick={() => void openProspectModal(p)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void openProspectModal(p);
                        }
                      }}
                    >
                      <td>
                        <div className="company-name">{p.businessName}</div>
                        <div className="meta-sub">
                          {[domainOrSite, locationText]
                            .filter(Boolean)
                            .join(" · ") || "No domain yet"}
                        </div>
                      </td>
                      <td>
                        <div
                          style={{
                            color: "var(--text-primary)",
                            fontSize: "14px",
                          }}
                        >
                          {businessLabel}
                        </div>
                        <div className="meta-sub">
                          {humanLabel("companySize", p.companySize)} ·{" "}
                          {humanLabel("fit", p.fit)} fit
                        </div>
                      </td>
                      <td>
                        <span className="stage-badge">
                          <span
                            className="status-dot"
                            style={{ background: getStageDot(p.stage) }}
                            aria-hidden="true"
                          />
                          {humanLabel("stage", p.stage)}
                        </span>
                        <div className="meta-sub">{getReadinessSummary(p)}</div>
                      </td>
                      <td>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "20px",
                          }}
                        >
                          <div>
                            <div
                              style={{
                                color: "var(--text-primary)",
                                fontSize: "14px",
                              }}
                            >
                              {getNextStepText(p)}
                            </div>
                            <div className="meta-sub">
                              {p.ownerName || "Unassigned"}
                              {p.contactName
                                ? ` · ${p.contactName}`
                                : " · Missing contact"}
                            </div>
                          </div>
                          <span className="row-arrow" aria-hidden="true">
                            ›
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ProspectModal
        open={modalOpen}
        prospect={selectedProspect}
        session={session}
        members={members}
        taxonomy={taxonomy}
        sequences={sequences}
        onClose={() => {
          modalRequestIdRef.current += 1;
          setModalOpen(false);
        }}
        onSaved={handleModalSaved}
        onToast={onToast}
      />
    </section>
  );
}
