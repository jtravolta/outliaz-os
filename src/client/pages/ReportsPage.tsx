import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  reportsApi,
  type ReportExportType,
  type ReportRange,
  type ReportsSummaryResponse,
} from "../api/client";

export interface ReportsPageProps {
  onToast: (message: string) => void;
}

const RANGE_OPTIONS: Array<{ id: ReportRange; label: string }> = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
  { id: "all", label: "All time" },
];

const EXPORT_OPTIONS: Array<{ id: ReportExportType; label: string }> = [
  { id: "prospects", label: "Prospects CSV" },
  { id: "funnel", label: "Funnel CSV" },
  { id: "offers", label: "Offers CSV" },
  { id: "seats", label: "Team activity CSV" },
];

function formatRoleLabel(role: string): string {
  if (role === "OWNER") return "Owner";
  if (role === "ADMIN") return "Admin";
  return "Member";
}

export function ReportsPage({ onToast }: ReportsPageProps) {
  const [range, setRange] = useState<ReportRange>("30d");
  const [exportType, setExportType] = useState<ReportExportType>("prospects");
  const [data, setData] = useState<ReportsSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const loadReports = useCallback(
    async (selectedRange: ReportRange) => {
      setLoading(true);
      try {
        const res = await reportsApi.get(selectedRange);
        setData(res);
      } catch {
        onToast("Unable to load reports.");
      } finally {
        setLoading(false);
      }
    },
    [onToast],
  );

  useEffect(() => {
    void loadReports(range);
  }, [range, loadReports]);

  async function handleExport() {
    setExporting(true);
    try {
      const { csv, filename } = await reportsApi.exportCsv({
        type: exportType,
        range,
      });
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onToast(`Downloaded ${filename}`);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  }

  const maxFunnelCount = Math.max(
    1,
    ...(data?.funnel.map((f) => f.count) ?? [0]),
  );

  return (
    <section
      id="view-reports"
      style={{ display: "flex", flexDirection: "column", gap: "32px" }}
    >
      <div className="page-head">
        <div>
          <h1>Reports &amp; Analytics</h1>
          <p>
            Track pipeline conversion, reply performance, and team activity
            across your workspace.
          </p>
        </div>
        <div className="actions" style={{ flexWrap: "wrap" }}>
          <select
            aria-label="Export dataset"
            className="select select-sm"
            value={exportType}
            onChange={(e) => setExportType(e.target.value as ReportExportType)}
          >
            {EXPORT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={exporting}
            onClick={() => void handleExport()}
          >
            {exporting ? "Exporting…" : "Download CSV"}
          </button>
        </div>
      </div>

      {/* Date Range Selector */}
      <div
        className="stage-strip"
        role="group"
        aria-label="Report date range"
      >
        {RANGE_OPTIONS.map((opt) => {
          const active = range === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`stage-pill${active ? " active" : ""}`}
              aria-pressed={active}
              onClick={() => setRange(opt.id)}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {loading && !data ? (
        <div className="surface-card panel-pad">
          <div className="empty-state">
            <p>Loading analytics…</p>
          </div>
        </div>
      ) : data ? (
        <>
          {/* 4-Metric Summary Strip */}
          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">Total prospects</span>
              <span className="metric-value tabular">
                {data.totals.totalProspects}
              </span>
              <span className="metric-sub tabular">
                {data.totals.activePipeline} active in pipeline
              </span>
            </div>

            <div className="metric-card">
              <span className="metric-label">Emails sent</span>
              <span className="metric-value tabular">
                {data.totals.sentEmails}
              </span>
              <span className="metric-sub tabular">
                {data.totals.openRate}% open rate ({data.totals.openedEmails}{" "}
                opened)
              </span>
            </div>

            <div className="metric-card">
              <span className="metric-label">Replies received</span>
              <span
                className="metric-value tabular"
                style={
                  data.totals.repliedProspects > 0
                    ? { color: "var(--accent)" }
                    : undefined
                }
              >
                {data.totals.repliedProspects}
              </span>
              <span className="metric-sub tabular">
                {data.totals.replyRate}% reply rate
              </span>
            </div>

            <div className="metric-card">
              <span className="metric-label">Meetings &amp; wins</span>
              <span className="metric-value tabular">
                {data.totals.meetingsBooked}
              </span>
              <span className="metric-sub tabular">
                {data.totals.wonDeals} won deals
              </span>
            </div>
          </div>

          {/* 11-Stage Pipeline Funnel */}
          <div className="surface-card panel-pad">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                marginBottom: "18px",
                gap: "12px",
              }}
            >
              <h2
                style={{
                  margin: 0,
                  fontSize: "18px",
                  fontWeight: 600,
                  letterSpacing: "-0.015em",
                }}
              >
                Pipeline Funnel
              </h2>
              <span
                className="tabular"
                style={{ fontSize: "13px", color: "var(--text-muted)" }}
              >
                {data.totals.totalProspects} prospects
              </span>
            </div>

            <div>
              {data.funnel.map((row) => {
                const widthPct =
                  row.count > 0
                    ? Math.max(4, Math.round((row.count / maxFunnelCount) * 100))
                    : 0;
                return (
                  <div key={row.stage} className="funnel-row">
                    <span
                      style={{
                        fontSize: "13.5px",
                        fontWeight: 500,
                        color: "var(--text-primary)",
                      }}
                    >
                      {row.label}
                    </span>
                    <div className="funnel-bar-track" aria-hidden="true">
                      <div
                        className="funnel-bar-fill"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <span
                      className="tabular"
                      style={{
                        textAlign: "right",
                        fontSize: "13px",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <strong style={{ color: "var(--text-primary)" }}>
                        {row.count}
                      </strong>{" "}
                      ({row.sharePct}%)
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Performance by Offer & Industry */}
          <div className="split-equal">
            <div className="surface-card">
              <div
                style={{
                  padding: "22px 28px 14px",
                  borderBottom: "1px solid var(--border-hairline)",
                }}
              >
                <h2
                  style={{
                    margin: 0,
                    fontSize: "17px",
                    fontWeight: 600,
                    letterSpacing: "-0.015em",
                  }}
                >
                  Performance by Offer
                </h2>
              </div>
              {data.byOffer.length === 0 ? (
                <div className="panel-pad" style={{ color: "var(--text-muted)" }}>
                  Create offers and link them to sequences to compare offer
                  performance.
                </div>
              ) : (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Offer</th>
                        <th scope="col">Enrolled</th>
                        <th scope="col">Sent</th>
                        <th scope="col">Replied</th>
                        <th scope="col">Reply rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byOffer.map((row) => (
                        <tr key={row.offerId} style={{ cursor: "default" }}>
                          <td style={{ fontWeight: 500 }}>{row.offerName}</td>
                          <td className="tabular">{row.enrolled}</td>
                          <td className="tabular">{row.sent}</td>
                          <td className="tabular">{row.replied}</td>
                          <td className="tabular">{row.replyRate}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="surface-card">
              <div
                style={{
                  padding: "22px 28px 14px",
                  borderBottom: "1px solid var(--border-hairline)",
                }}
              >
                <h2
                  style={{
                    margin: 0,
                    fontSize: "17px",
                    fontWeight: 600,
                    letterSpacing: "-0.015em",
                  }}
                >
                  Performance by Industry
                </h2>
              </div>
              {data.byIndustry.length === 0 ? (
                <div className="panel-pad" style={{ color: "var(--text-muted)" }}>
                  No industry breakdown yet for this date range.
                </div>
              ) : (
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Industry</th>
                        <th scope="col">Prospects</th>
                        <th scope="col">Qualified</th>
                        <th scope="col">Replied</th>
                        <th scope="col">Meetings</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.byIndustry.map((row) => (
                        <tr
                          key={row.industrySlug}
                          style={{ cursor: "default" }}
                        >
                          <td style={{ fontWeight: 500 }}>
                            {row.industryLabel}
                          </td>
                          <td className="tabular">{row.prospects}</td>
                          <td className="tabular">{row.qualified}</td>
                          <td className="tabular">{row.replied}</td>
                          <td className="tabular">{row.meetings}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Per-Seat Activity Breakdown */}
          <div className="surface-card">
            <div
              style={{
                padding: "22px 28px 14px",
                borderBottom: "1px solid var(--border-hairline)",
              }}
            >
              <h2
                style={{
                  margin: 0,
                  fontSize: "17px",
                  fontWeight: 600,
                  letterSpacing: "-0.015em",
                }}
              >
                Team Seat Activity
              </h2>
            </div>
            {data.bySeat.length === 0 ? (
              <div className="panel-pad" style={{ color: "var(--text-muted)" }}>
                No team seat activity recorded yet.
              </div>
            ) : (
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Team member</th>
                      <th scope="col">Role</th>
                      <th scope="col">Researched</th>
                      <th scope="col">Qualified</th>
                      <th scope="col">Contacted</th>
                      <th scope="col">Replies handled</th>
                      <th scope="col">Meetings</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.bySeat.map((seat) => (
                      <tr key={seat.userId} style={{ cursor: "default" }}>
                        <td style={{ fontWeight: 600 }}>{seat.name}</td>
                        <td style={{ color: "var(--text-secondary)" }}>
                          {formatRoleLabel(seat.role)}
                        </td>
                        <td className="tabular">{seat.researched}</td>
                        <td className="tabular">{seat.qualified}</td>
                        <td className="tabular">{seat.contacted}</td>
                        <td className="tabular">{seat.repliesHandled}</td>
                        <td className="tabular">{seat.meetings}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
