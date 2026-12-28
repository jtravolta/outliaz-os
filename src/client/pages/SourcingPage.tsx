import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  sourcingApi,
  type ImportBatch,
  type ImportUploadResponse,
  type LeadSource,
} from "../api/client";

export interface SourcingPageProps {
  workspaceId: string;
  onImportCompleted: () => void;
  onToast: (message: string) => void;
}

const CANONICAL_FIELD_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "Ignore column" },
  { value: "businessName", label: "Company name" },
  { value: "website", label: "Website or domain" },
  { value: "contactEmail", label: "Contact email" },
  { value: "contactPhone", label: "Contact phone" },
  { value: "contactName", label: "Contact name" },
  { value: "city", label: "City" },
  { value: "region", label: "Region / State" },
  { value: "countryCode", label: "Country code" },
  { value: "market", label: "Market" },
  { value: "employeeCount", label: "Employee count" },
  { value: "externalPlaceId", label: "Directory place ID" },
];

function formatBatchStatus(status: ImportBatch["status"]): {
  label: string;
  dot: string;
} {
  if (status === "COMPLETED") return { label: "Completed", dot: "var(--ok)" };
  if (status === "FAILED") return { label: "Failed", dot: "var(--danger)" };
  if (status === "QUEUED" || status === "PROCESSING") {
    return { label: "Processing", dot: "var(--info)" };
  }
  return { label: "Preview", dot: "var(--warn)" };
}

export function SourcingPage({
  workspaceId,
  onImportCompleted,
  onToast,
}: SourcingPageProps) {
  const [batches, setBatches] = useState<ImportBatch[]>([]);
  const [sources, setSources] = useState<LeadSource[]>([]);
  const [loading, setLoading] = useState(true);

  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [preview, setPreview] = useState<ImportUploadResponse | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [targetCountry, setTargetCountry] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Connected sources creation / run
  const [showNewSource, setShowNewSource] = useState(false);
  const [newSourceName, setNewSourceName] = useState("");
  const [newSourceKind, setNewSourceKind] = useState<"APIFY" | "WEBHOOK">(
    "APIFY",
  );
  const [newSourceDatasetId, setNewSourceDatasetId] = useState("");
  const [creatingSource, setCreatingSource] = useState(false);
  const [runningSourceId, setRunningSourceId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [bRes, sRes] = await Promise.all([
        sourcingApi.listBatches(),
        sourcingApi.listSources(),
      ]);
      setBatches(bRes.batches);
      setSources(sRes.sources);
    } catch {
      onToast("Unable to load sourcing data.");
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Poll while any batch is still queued or processing
  useEffect(() => {
    const hasPending = batches.some(
      (b) => b.status === "QUEUED" || b.status === "PROCESSING",
    );
    if (!hasPending) return;
    const timer = window.setTimeout(() => {
      void loadData();
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [batches, loadData]);

  async function handleFileSelected(file: File) {
    setUploading(true);
    setErrorMsg(null);
    try {
      const res = await sourcingApi.uploadFile(file);
      setPreview(res);
      setMapping(res.suggestedMapping);
      onToast(`Loaded ${res.totalRows} rows from ${res.filename}`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Could not read import file.",
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleConfirmImport() {
    if (!preview) return;
    setConfirming(true);
    setErrorMsg(null);
    try {
      const cleanedMapping: Record<string, string> = {};
      for (const [header, field] of Object.entries(mapping)) {
        if (field) cleanedMapping[header] = field;
      }
      const country = targetCountry.trim().toUpperCase();
      await sourcingApi.confirmBatch(
        preview.batchId,
        {
          targetCountry: country.length === 2 ? country : null,
          mapping: cleanedMapping,
        },
        { inline: preview.totalRows <= 500 },
      );
      setPreview(null);
      setMapping({});
      setTargetCountry("");
      await loadData();
      onImportCompleted();
      onToast("Lead import completed");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to confirm import.",
      );
    } finally {
      setConfirming(false);
    }
  }

  async function handleCreateSource(e: React.FormEvent) {
    e.preventDefault();
    if (!newSourceName.trim()) return;
    setCreatingSource(true);
    setErrorMsg(null);
    try {
      const config =
        newSourceKind === "APIFY" && newSourceDatasetId.trim()
          ? { datasetId: newSourceDatasetId.trim() }
          : undefined;
      await sourcingApi.createSource({
        name: newSourceName.trim(),
        kind: newSourceKind,
        config,
        enabled: true,
      });
      setNewSourceName("");
      setNewSourceDatasetId("");
      setShowNewSource(false);
      await loadData();
      onToast("Connected lead source");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Could not create source.",
      );
    } finally {
      setCreatingSource(false);
    }
  }

  async function handleRunApify(source: LeadSource) {
    setRunningSourceId(source.id);
    setErrorMsg(null);
    try {
      const res = await sourcingApi.runApifySource(source.id);
      await loadData();
      onImportCompleted();
      onToast(
        `Imported ${res.run.createdCount} leads (${res.run.duplicateCount} duplicates skipped)`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to run scraper source.",
      );
    } finally {
      setRunningSourceId(null);
    }
  }

  const webhookUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/ingest/webhook/${workspaceId}`
      : `/api/ingest/webhook/${workspaceId}`;

  return (
    <section
      id="view-sourcing"
      style={{ display: "flex", flexDirection: "column", gap: "28px" }}
    >
      <div className="page-head">
        <div>
          <h1>Sourcing &amp; Imports</h1>
          <p>
            Bring in fresh lead lists with automatic duplicate protection and
            zero fake research.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadData()}
          >
            Refresh
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div className="inline-alert" role="alert">
          {errorMsg}
        </div>
      ) : null}

      <div className="split-wide">
        {/* Left: File Import + Preview Mapper + Batch History */}
        <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
          <div
            className="surface-card panel-pad"
            style={{ display: "flex", flexDirection: "column", gap: "24px" }}
          >
            <div>
              <h2
                style={{
                  margin: 0,
                  fontSize: "18px",
                  fontWeight: 600,
                  letterSpacing: "-0.015em",
                }}
              >
                Import Lead List
              </h2>
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: "14px",
                  color: "var(--text-secondary)",
                }}
              >
                Upload a CSV, JSON, or JSONL export, map your columns, and
                automatically skip existing duplicates.
              </p>
            </div>

            {!preview ? (
              <div
                className={`dropzone${dragging ? " dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFileSelected(file);
                }}
              >
                <div style={{ fontSize: "16px", fontWeight: 600 }}>
                  Drop your CSV or JSON export here
                </div>
                <p
                  style={{
                    margin: "10px auto 22px",
                    maxWidth: "440px",
                    fontSize: "14px",
                    color: "var(--text-muted)",
                  }}
                >
                  Imported companies always start at <strong>New</strong> so
                  your team verifies real fit before anyone is contacted.
                </p>
                <input
                  ref={fileInputRef}
                  id="lead-file-input"
                  type="file"
                  accept=".csv,.json,.jsonl,.ndjson"
                  className="sr-only"
                  aria-label="Upload lead list file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFileSelected(file);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploading ? "Reading file…" : "Choose file to import"}
                </button>
              </div>
            ) : (
              <div
                style={{ display: "flex", flexDirection: "column", gap: "20px" }}
              >
                <div
                  className="well"
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "12px",
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>{preview.filename}</div>
                    <div
                      className="tabular"
                      style={{ fontSize: "13px", color: "var(--text-muted)" }}
                    >
                      {preview.totalRows} rows ready ·{" "}
                      {preview.parseErrors.length} parse warnings
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setPreview(null)}
                  >
                    Choose different file
                  </button>
                </div>

                {/* Column Mapper */}
                <div>
                  <div className="field-label">
                    <span>Column mapping</span>
                    <span
                      style={{ fontSize: "12.5px", color: "var(--text-muted)" }}
                    >
                      Match file headers to prospect fields
                    </span>
                  </div>
                  <div className="field-grid-2">
                    {preview.headers.map((header) => (
                      <div key={header} className="well" style={{ padding: "12px 14px" }}>
                        <label
                          htmlFor={`map-${header}`}
                          className="field-sublabel"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {header}
                        </label>
                        <select
                          id={`map-${header}`}
                          className="select select-sm"
                          style={{ width: "100%" }}
                          value={mapping[header] ?? ""}
                          onChange={(e) =>
                            setMapping((prev) => ({
                              ...prev,
                              [header]: e.target.value,
                            }))
                          }
                        >
                          {CANONICAL_FIELD_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Preview Table */}
                {preview.previewRows.length > 0 ? (
                  <div className="well" style={{ padding: 0, overflow: "hidden" }}>
                    <div className="table-scroll">
                      <table>
                        <thead>
                          <tr>
                            {preview.headers.slice(0, 5).map((h) => (
                              <th key={h} scope="col">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {preview.previewRows.slice(0, 5).map((row) => (
                            <tr key={row.line} style={{ cursor: "default" }}>
                              {preview.headers.slice(0, 5).map((h) => (
                                <td key={h} style={{ padding: "12px 20px" }}>
                                  {String(row.data[h] ?? "")}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {/* Target Country & Confirm */}
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "flex-end",
                    justifyContent: "space-between",
                    gap: "14px",
                  }}
                >
                  <div style={{ width: "220px" }}>
                    <label
                      htmlFor="import-target-country"
                      className="field-sublabel"
                    >
                      Default country code (optional)
                    </label>
                    <input
                      id="import-target-country"
                      type="text"
                      maxLength={2}
                      className="input input-sm"
                      placeholder="e.g. GB or US"
                      value={targetCountry}
                      onChange={(e) => setTargetCountry(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-accent"
                    disabled={confirming}
                    onClick={() => void handleConfirmImport()}
                  >
                    {confirming ? "Importing…" : "Confirm Import"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Batch History */}
          <div className="surface-card panel-pad">
            <h2
              style={{
                margin: "0 0 18px",
                fontSize: "17px",
                fontWeight: 600,
                letterSpacing: "-0.015em",
              }}
            >
              Recent Imports
            </h2>

            {loading && batches.length === 0 ? (
              <p style={{ color: "var(--text-muted)", margin: 0 }}>
                Loading import history…
              </p>
            ) : batches.length === 0 ? (
              <p style={{ color: "var(--text-muted)", margin: 0 }}>
                No import batches yet. Upload a CSV or JSON file above to add
                leads.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {batches.map((batch) => {
                  const st = formatBatchStatus(batch.status);
                  return (
                    <div
                      key={batch.id}
                      className="well"
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                      }}
                    >
                      <div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "10px",
                            flexWrap: "wrap",
                          }}
                        >
                          <span style={{ fontWeight: 600 }}>
                            {batch.fileName}
                          </span>
                          <span className="stage-badge">
                            <span
                              className="status-dot"
                              style={{ background: st.dot }}
                              aria-hidden="true"
                            />
                            {st.label}
                          </span>
                        </div>
                        <div
                          className="tabular"
                          style={{
                            fontSize: "13px",
                            color: "var(--text-secondary)",
                            marginTop: "6px",
                          }}
                        >
                          {batch.createdCount} added · {batch.duplicateCount}{" "}
                          duplicates skipped · {batch.errorCount} errors
                        </div>
                      </div>

                      {batch.errorCount > 0 ? (
                        <a
                          href={`/api/imports/${batch.id}/errors.csv`}
                          download={`${batch.id}-errors.csv`}
                          className="btn btn-secondary btn-sm"
                          style={{ textDecoration: "none" }}
                        >
                          Download error CSV
                        </a>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right: Connected Sources */}
        <div
          className="surface-card panel-pad"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "12px",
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
              Connected Sources
            </h2>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowNewSource((v) => !v)}
            >
              + Add source
            </button>
          </div>

          {showNewSource ? (
            <form
              onSubmit={(e) => void handleCreateSource(e)}
              className="well"
              style={{ display: "flex", flexDirection: "column", gap: "12px" }}
            >
              <div>
                <label htmlFor="source-name" className="field-sublabel">
                  Source name
                </label>
                <input
                  id="source-name"
                  type="text"
                  className="input input-sm"
                  placeholder="e.g. UK Dental Clinics Scraper"
                  value={newSourceName}
                  onChange={(e) => setNewSourceName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="source-kind" className="field-sublabel">
                  Connector type
                </label>
                <select
                  id="source-kind"
                  className="select select-sm"
                  style={{ width: "100%" }}
                  value={newSourceKind}
                  onChange={(e) =>
                    setNewSourceKind(e.target.value as "APIFY" | "WEBHOOK")
                  }
                >
                  <option value="APIFY">Apify Scraper</option>
                  <option value="WEBHOOK">Inbound Lead Webhook</option>
                </select>
              </div>
              {newSourceKind === "APIFY" ? (
                <div>
                  <label htmlFor="source-dataset" className="field-sublabel">
                    Apify dataset ID (optional in test mode)
                  </label>
                  <input
                    id="source-dataset"
                    type="text"
                    className="input input-sm"
                    placeholder="Dataset ID"
                    value={newSourceDatasetId}
                    onChange={(e) => setNewSourceDatasetId(e.target.value)}
                  />
                </div>
              ) : null}
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "10px",
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowNewSource(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={creatingSource || !newSourceName.trim()}
                >
                  {creatingSource ? "Saving…" : "Save source"}
                </button>
              </div>
            </form>
          ) : null}

          <div
            className="well"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
              }}
            >
              <div>
                <div style={{ fontSize: "14.5px", fontWeight: 600 }}>
                  Inbound Lead Webhook
                </div>
                <div
                  style={{
                    fontSize: "13px",
                    color: "var(--text-muted)",
                    marginTop: "3px",
                  }}
                >
                  Push leads from external forms or tools with HMAC signing
                </div>
              </div>
              <span className="stage-badge">
                <span
                  className="status-dot"
                  style={{ background: "var(--ok)" }}
                  aria-hidden="true"
                />
                Ready
              </span>
            </div>
            <div
              className="mono"
              style={{
                fontSize: "12px",
                color: "var(--text-secondary)",
                wordBreak: "break-all",
                paddingTop: "6px",
                borderTop: "1px solid var(--border-hairline)",
              }}
            >
              {webhookUrl}
            </div>
          </div>

          {sources.length === 0 ? (
            <div
              className="well"
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "16px",
              }}
            >
              <div>
                <div style={{ fontSize: "14.5px", fontWeight: 600 }}>
                  Apify Scrapers
                </div>
                <div
                  style={{
                    fontSize: "13px",
                    color: "var(--text-muted)",
                    marginTop: "3px",
                  }}
                >
                  Add a scraper source to import Google Maps or directory leads
                </div>
              </div>
              <span className="stage-badge">
                <span
                  className="status-dot"
                  style={{ background: "var(--info)" }}
                  aria-hidden="true"
                />
                Available
              </span>
            </div>
          ) : (
            sources.map((src) => (
              <div
                key={src.id}
                className="well"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "14px",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "14.5px", fontWeight: 600 }}>
                    {src.name}
                  </div>
                  <div
                    style={{
                      fontSize: "12.5px",
                      color: "var(--text-muted)",
                      marginTop: "3px",
                    }}
                  >
                    {src.kind === "APIFY"
                      ? "Apify Scraper"
                      : src.kind === "WEBHOOK"
                        ? "Lead Webhook"
                        : "CSV Source"}
                    {src.lastRunAt
                      ? ` · Last run ${new Date(src.lastRunAt).toLocaleDateString()}`
                      : " · Never run"}
                  </div>
                </div>
                {src.kind === "APIFY" ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={runningSourceId === src.id}
                    onClick={() => void handleRunApify(src)}
                  >
                    {runningSourceId === src.id ? "Running…" : "Run now"}
                  </button>
                ) : (
                  <span className="stage-badge">
                    <span
                      className="status-dot"
                      style={{ background: "var(--ok)" }}
                      aria-hidden="true"
                    />
                    Active
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
