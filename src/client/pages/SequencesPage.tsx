import { useCallback, useEffect, useMemo, useState } from "react";
import {
  POTENTIAL_SERVICES,
  humanLabel,
  type PotentialServiceSlug,
} from "../../shared/taxonomy";
import {
  ApiError,
  offersApi,
  sequencesApi,
  type AgencyOffer,
  type SequenceDetailResponse,
  type SequenceSummary,
  type SessionContext,
} from "../api/client";

export interface SequencesPageProps {
  session: SessionContext;
  onSequencesChanged: () => void;
  onToast: (message: string) => void;
}

function getSequenceStatusMeta(status: SequenceSummary["status"]): {
  label: string;
  dot: string;
} {
  if (status === "ACTIVE") return { label: "Active", dot: "var(--ok)" };
  if (status === "PAUSED") return { label: "Paused", dot: "var(--warn)" };
  if (status === "ARCHIVED")
    return { label: "Archived", dot: "var(--text-muted)" };
  return { label: "Draft", dot: "var(--info)" };
}

export function SequencesPage({
  session,
  onSequencesChanged,
  onToast,
}: SequencesPageProps) {
  const [sequences, setSequences] = useState<SequenceSummary[]>([]);
  const [offers, setOffers] = useState<AgencyOffer[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedSeqId, setSelectedSeqId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SequenceDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Create sequence form state
  const [showNewSeq, setShowNewSeq] = useState(false);
  const [seqName, setSeqName] = useState("");
  const [seqOfferId, setSeqOfferId] = useState("");
  const [seqDesc, setSeqDesc] = useState("");
  const [creatingSeq, setCreatingSeq] = useState(false);

  // Add step form state
  const [showNewStep, setShowNewStep] = useState(false);
  const [stepDelayDays, setStepDelayDays] = useState("0");
  const [stepSubject, setStepSubject] = useState("");
  const [stepBody, setStepBody] = useState("");
  const [addingStep, setAddingStep] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);

  // Create / edit offer form state
  const [showOfferForm, setShowOfferForm] = useState(false);
  const [editingOfferId, setEditingOfferId] = useState<string | null>(null);
  const [offerName, setOfferName] = useState("");
  const [offerSummary, setOfferSummary] = useState("");
  const [offerValueProp, setOfferValueProp] = useState("");
  const [offerCta, setOfferCta] = useState("");
  const [offerServices, setOfferServices] = useState<PotentialServiceSlug[]>(
    [],
  );
  const [savingOffer, setSavingOffer] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canManageStatus =
    session.role === "OWNER" || session.role === "ADMIN";

  const offerById = useMemo(() => {
    const map = new Map<string, AgencyOffer>();
    for (const o of offers) map.set(o.id, o);
    return map;
  }, [offers]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [seqRes, offRes] = await Promise.all([
        sequencesApi.list(),
        offersApi.list(),
      ]);
      setSequences(seqRes.sequences);
      setOffers(offRes.offers);
      setSelectedSeqId((prev) => {
        if (prev && seqRes.sequences.some((s) => s.id === prev)) return prev;
        return seqRes.sequences[0]?.id ?? null;
      });
    } catch {
      onToast("Unable to load sequences and offers.");
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  const loadDetail = useCallback(
    async (id: string) => {
      setDetailLoading(true);
      try {
        const res = await sequencesApi.get(id);
        setDetail(res);
      } catch {
        onToast("Could not load sequence details.");
      } finally {
        setDetailLoading(false);
      }
    },
    [onToast],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!selectedSeqId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedSeqId);
  }, [selectedSeqId, loadDetail]);

  async function handleCreateSequence(e: React.FormEvent) {
    e.preventDefault();
    if (!seqName.trim()) return;
    setCreatingSeq(true);
    setErrorMsg(null);
    try {
      const res = await sequencesApi.create({
        name: seqName.trim(),
        offerId: seqOfferId || null,
        description: seqDesc.trim() || null,
      });
      setSeqName("");
      setSeqOfferId("");
      setSeqDesc("");
      setShowNewSeq(false);
      await loadAll();
      setSelectedSeqId(res.sequence.id);
      onSequencesChanged();
      onToast(`Created sequence "${res.sequence.name}"`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to create sequence.",
      );
    } finally {
      setCreatingSeq(false);
    }
  }

  async function handleAddStep(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || !stepSubject.trim() || !stepBody.trim()) return;
    setAddingStep(true);
    setErrorMsg(null);
    try {
      const nextOrder =
        detail.steps.length > 0
          ? Math.max(...detail.steps.map((s) => s.stepOrder)) + 1
          : 1;
      const delay = Math.max(0, Number.parseInt(stepDelayDays, 10) || 0);
      await sequencesApi.addStep(detail.sequence.id, {
        stepOrder: nextOrder,
        delayDays: delay,
        subjectTemplate: stepSubject.trim(),
        bodyTemplate: stepBody.trim(),
      });
      setStepSubject("");
      setStepBody("");
      setStepDelayDays("3");
      setShowNewStep(false);
      await Promise.all([loadDetail(detail.sequence.id), loadAll()]);
      onSequencesChanged();
      onToast(`Added step ${nextOrder}`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to add step.",
      );
    } finally {
      setAddingStep(false);
    }
  }

  async function handleDeleteStep(stepId: string) {
    if (!detail) return;
    setErrorMsg(null);
    try {
      await sequencesApi.deleteStep(detail.sequence.id, stepId);
      await Promise.all([loadDetail(detail.sequence.id), loadAll()]);
      onSequencesChanged();
      onToast("Step removed");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to remove step.",
      );
    }
  }

  async function handleToggleSequenceStatus() {
    if (!detail) return;
    setStatusBusy(true);
    setErrorMsg(null);
    try {
      const isActive = detail.sequence.status === "ACTIVE";
      if (isActive) {
        await sequencesApi.pause(detail.sequence.id);
        onToast(`Paused "${detail.sequence.name}"`);
      } else {
        await sequencesApi.activate(detail.sequence.id);
        onToast(`Activated "${detail.sequence.name}"`);
      }
      await Promise.all([loadDetail(detail.sequence.id), loadAll()]);
      onSequencesChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : "Unable to update sequence status.",
      );
    } finally {
      setStatusBusy(false);
    }
  }

  function openNewOfferForm() {
    setEditingOfferId(null);
    setOfferName("");
    setOfferSummary("");
    setOfferValueProp("");
    setOfferCta("");
    setOfferServices([]);
    setShowOfferForm(true);
  }

  function openEditOfferForm(offer: AgencyOffer) {
    setEditingOfferId(offer.id);
    setOfferName(offer.name);
    setOfferSummary(offer.summary);
    setOfferValueProp(offer.valueProp ?? "");
    setOfferCta(offer.ctaText ?? "");
    setOfferServices(offer.targetServices ?? []);
    setShowOfferForm(true);
  }

  function toggleOfferService(slug: PotentialServiceSlug) {
    setOfferServices((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
    );
  }

  async function handleSaveOffer(e: React.FormEvent) {
    e.preventDefault();
    if (!offerName.trim() || !offerSummary.trim()) return;
    setSavingOffer(true);
    setErrorMsg(null);
    try {
      const payload = {
        name: offerName.trim(),
        summary: offerSummary.trim(),
        valueProp: offerValueProp.trim() || null,
        ctaText: offerCta.trim() || null,
        targetServices: offerServices,
      };
      if (editingOfferId) {
        await offersApi.update(editingOfferId, payload);
        onToast(`Updated offer "${payload.name}"`);
      } else {
        await offersApi.create(payload);
        onToast(`Created offer "${payload.name}"`);
      }
      setShowOfferForm(false);
      setEditingOfferId(null);
      await loadAll();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to save offer.",
      );
    } finally {
      setSavingOffer(false);
    }
  }

  async function handleDeleteOffer(offer: AgencyOffer) {
    setErrorMsg(null);
    try {
      await offersApi.remove(offer.id);
      await loadAll();
      onToast(`Removed offer "${offer.name}"`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to delete offer.",
      );
    }
  }

  return (
    <section
      id="view-sequences"
      style={{ display: "flex", flexDirection: "column", gap: "28px" }}
    >
      <div className="page-head">
        <div>
          <h1>Sequences &amp; Offers</h1>
          <p>
            Build evidence-led multi-step outreach grounded in your agency&apos;s
            core service offers.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={openNewOfferForm}
          >
            + New offer
          </button>
          <button
            type="button"
            className="btn btn-accent"
            onClick={() => setShowNewSeq((v) => !v)}
          >
            + New sequence
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div className="inline-alert" role="alert">
          {errorMsg}
        </div>
      ) : null}

      <div className="split-wide">
        {/* Left: Sequences List & Step Timeline */}
        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          {showNewSeq ? (
            <form
              className="surface-card panel-pad"
              onSubmit={(e) => void handleCreateSequence(e)}
              style={{ display: "flex", flexDirection: "column", gap: "14px" }}
            >
              <div
                style={{
                  fontSize: "16px",
                  fontWeight: 600,
                  color: "var(--text-primary)",
                }}
              >
                Create sequence
              </div>
              <div className="field-grid-2">
                <div>
                  <label htmlFor="new-seq-name" className="field-sublabel">
                    Sequence name
                  </label>
                  <input
                    id="new-seq-name"
                    type="text"
                    className="input input-sm"
                    placeholder="e.g. Clinic Enquiry Audit"
                    value={seqName}
                    onChange={(e) => setSeqName(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="new-seq-offer" className="field-sublabel">
                    Linked offer (optional)
                  </label>
                  <select
                    id="new-seq-offer"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={seqOfferId}
                    onChange={(e) => setSeqOfferId(e.target.value)}
                  >
                    <option value="">No linked offer</option>
                    {offers.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="new-seq-desc" className="field-sublabel">
                  Description
                </label>
                <input
                  id="new-seq-desc"
                  type="text"
                  className="input input-sm"
                  placeholder="Short internal note on when to use this sequence"
                  value={seqDesc}
                  onChange={(e) => setSeqDesc(e.target.value)}
                />
              </div>
              <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowNewSeq(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={creatingSeq || !seqName.trim()}
                >
                  {creatingSeq ? "Creating…" : "Create sequence"}
                </button>
              </div>
            </form>
          ) : null}

          {/* Sequence Selector Pills */}
          {sequences.length > 0 ? (
            <div
              className="stage-strip"
              role="group"
              aria-label="Select sequence"
            >
              {sequences.map((seq) => {
                const active = seq.id === selectedSeqId;
                const meta = getSequenceStatusMeta(seq.status);
                return (
                  <button
                    key={seq.id}
                    type="button"
                    className={`stage-pill${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setSelectedSeqId(seq.id)}
                  >
                    <span
                      className="status-dot"
                      style={{ background: meta.dot }}
                      aria-hidden="true"
                    />
                    <span>{seq.name}</span>
                    <span className="tabular" style={{ opacity: 0.72, fontSize: "12px" }}>
                      {seq.stepCount} {seq.stepCount === 1 ? "step" : "steps"}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Selected Sequence Detail */}
          <div className="surface-card panel-pad">
            {loading && sequences.length === 0 ? (
              <div className="empty-state">
                <p>Loading sequences…</p>
              </div>
            ) : !detail && !detailLoading ? (
              <div className="empty-state">
                <h2>No sequences yet</h2>
                <p>
                  Create your first multi-step outreach sequence and link it to
                  an agency offer.
                </p>
                <button
                  type="button"
                  className="btn btn-accent"
                  onClick={() => setShowNewSeq(true)}
                >
                  + New sequence
                </button>
              </div>
            ) : detail ? (
              <>
                <div
                  style={{
                    paddingBottom: "22px",
                    borderBottom: "1px solid var(--border-hairline)",
                    display: "flex",
                    flexWrap: "wrap",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "16px",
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
                      <span
                        className="status-dot"
                        style={{
                          background: getSequenceStatusMeta(
                            detail.sequence.status,
                          ).dot,
                        }}
                        aria-hidden="true"
                      />
                      <h2
                        style={{
                          margin: 0,
                          fontSize: "19px",
                          fontWeight: 600,
                          letterSpacing: "-0.015em",
                        }}
                      >
                        {detail.sequence.name}
                      </h2>
                      <span className="stage-badge">
                        {getSequenceStatusMeta(detail.sequence.status).label}
                      </span>
                    </div>
                    <p
                      style={{
                        margin: "8px 0 0",
                        fontSize: "13.5px",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {detail.sequence.offerId &&
                      offerById.get(detail.sequence.offerId)
                        ? `Linked offer: ${offerById.get(detail.sequence.offerId)?.name} · `
                        : ""}
                      Automatically pauses the moment a prospect replies or
                      bounces.
                    </p>
                  </div>

                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      flexWrap: "wrap",
                    }}
                  >
                    <span className="stage-badge tabular">
                      {
                        detail.enrollments.filter((e) => e.status === "ACTIVE")
                          .length
                      }{" "}
                      enrolled
                    </span>
                    {canManageStatus ? (
                      <button
                        type="button"
                        className={
                          detail.sequence.status === "ACTIVE"
                            ? "btn btn-secondary btn-sm"
                            : "btn btn-accent btn-sm"
                        }
                        disabled={
                          statusBusy ||
                          (detail.sequence.status !== "ACTIVE" &&
                            detail.steps.length === 0)
                        }
                        onClick={() => void handleToggleSequenceStatus()}
                      >
                        {statusBusy
                          ? "Updating…"
                          : detail.sequence.status === "ACTIVE"
                            ? "Pause sequence"
                            : "Activate sequence"}
                      </button>
                    ) : null}
                  </div>
                </div>

                {/* Step Timeline */}
                <div>
                  {detail.steps.length === 0 ? (
                    <div className="empty-state" style={{ padding: "32px 16px" }}>
                      <p>
                        Add at least one email step before activating this
                        sequence.
                      </p>
                    </div>
                  ) : (
                    detail.steps.map((step) => (
                      <div key={step.id} className="step-item">
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: "15px", fontWeight: 600 }}>
                            Step {step.stepOrder} ·{" "}
                            {step.delayDays === 0
                              ? "Day 0"
                              : `+${step.delayDays} business ${step.delayDays === 1 ? "day" : "days"}`}
                          </div>
                          <div
                            style={{
                              fontSize: "13.5px",
                              color: "var(--text-secondary)",
                              marginTop: "6px",
                            }}
                          >
                            Subject: {step.subjectTemplate}
                          </div>
                          <p
                            style={{
                              margin: "8px 0 0",
                              fontSize: "13px",
                              color: "var(--text-muted)",
                              whiteSpace: "pre-wrap",
                            }}
                          >
                            {step.bodyTemplate}
                          </p>
                        </div>
                        <button
                          type="button"
                          className="btn-ghost"
                          onClick={() => void handleDeleteStep(step.id)}
                          aria-label={`Remove step ${step.stepOrder}`}
                        >
                          Remove
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {/* Add Step Form */}
                <div
                  style={{
                    marginTop: "20px",
                    paddingTop: "18px",
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  {!showNewStep ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setStepDelayDays(detail.steps.length === 0 ? "0" : "3");
                        setShowNewStep(true);
                      }}
                    >
                      + Add step
                    </button>
                  ) : (
                    <form
                      onSubmit={(e) => void handleAddStep(e)}
                      className="well"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "12px",
                      }}
                    >
                      <div className="field-grid-2">
                        <div>
                          <label
                            htmlFor="step-subject"
                            className="field-sublabel"
                          >
                            Subject line
                          </label>
                          <input
                            id="step-subject"
                            type="text"
                            className="input input-sm"
                            placeholder="Quick question on {{company}}'s enquiry flow"
                            value={stepSubject}
                            onChange={(e) => setStepSubject(e.target.value)}
                            required
                          />
                        </div>
                        <div>
                          <label htmlFor="step-delay" className="field-sublabel">
                            Wait (business days)
                          </label>
                          <input
                            id="step-delay"
                            type="number"
                            min={0}
                            max={90}
                            className="input input-sm tabular"
                            value={stepDelayDays}
                            onChange={(e) => setStepDelayDays(e.target.value)}
                          />
                        </div>
                      </div>
                      <div>
                        <label htmlFor="step-body" className="field-sublabel">
                          Email body
                        </label>
                        <textarea
                          id="step-body"
                          rows={4}
                          className="textarea"
                          placeholder="Hi {{contact_name}}, I noticed {{research_note}}..."
                          value={stepBody}
                          onChange={(e) => setStepBody(e.target.value)}
                          required
                        />
                      </div>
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
                          onClick={() => setShowNewStep(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={
                            addingStep ||
                            !stepSubject.trim() ||
                            !stepBody.trim()
                          }
                        >
                          {addingStep ? "Saving…" : "Save step"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </>
            ) : (
              <div className="empty-state">
                <p>Loading sequence…</p>
              </div>
            )}
          </div>
        </div>

        {/* Right: Canonical Agency Offers Library */}
        <div
          className="surface-card panel-pad"
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-start",
              gap: "12px",
            }}
          >
            <div>
              <h2
                style={{
                  margin: 0,
                  fontSize: "17px",
                  fontWeight: 600,
                  letterSpacing: "-0.015em",
                }}
              >
                Agency Offers
              </h2>
              <p
                style={{
                  margin: "6px 0 0",
                  fontSize: "13.5px",
                  color: "var(--text-muted)",
                }}
              >
                Reusable service scopes linked to your prospect opportunities.
              </p>
            </div>
          </div>

          {showOfferForm ? (
            <form
              onSubmit={(e) => void handleSaveOffer(e)}
              className="well"
              style={{ display: "flex", flexDirection: "column", gap: "12px" }}
            >
              <div style={{ fontSize: "14.5px", fontWeight: 600 }}>
                {editingOfferId ? "Edit offer" : "New agency offer"}
              </div>
              <div>
                <label htmlFor="offer-name" className="field-sublabel">
                  Offer name
                </label>
                <input
                  id="offer-name"
                  type="text"
                  className="input input-sm"
                  placeholder="e.g. Website & Enquiry Measurement"
                  value={offerName}
                  onChange={(e) => setOfferName(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="offer-summary" className="field-sublabel">
                  Summary
                </label>
                <textarea
                  id="offer-summary"
                  rows={2}
                  className="textarea"
                  placeholder="Audit the current enquiry journey and redesign key service pages."
                  value={offerSummary}
                  onChange={(e) => setOfferSummary(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="offer-value-prop" className="field-sublabel">
                  Value proposition (optional)
                </label>
                <input
                  id="offer-value-prop"
                  type="text"
                  className="input input-sm"
                  placeholder="Turn existing site visitors into tracked bookings"
                  value={offerValueProp}
                  onChange={(e) => setOfferValueProp(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="offer-cta" className="field-sublabel">
                  Call to action (optional)
                </label>
                <input
                  id="offer-cta"
                  type="text"
                  className="input input-sm"
                  placeholder="Open to a 15-minute walkthrough?"
                  value={offerCta}
                  onChange={(e) => setOfferCta(e.target.value)}
                />
              </div>
              <div>
                <div className="field-sublabel">Target services</div>
                <div className="chip-group">
                  {POTENTIAL_SERVICES.map((slug) => {
                    const active = offerServices.includes(slug);
                    return (
                      <button
                        key={slug}
                        type="button"
                        className={`chip${active ? " active" : ""}`}
                        aria-pressed={active}
                        onClick={() => toggleOfferService(slug)}
                      >
                        {humanLabel("potentialService", slug)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "10px",
                  marginTop: "4px",
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowOfferForm(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={
                    savingOffer || !offerName.trim() || !offerSummary.trim()
                  }
                >
                  {savingOffer
                    ? "Saving…"
                    : editingOfferId
                      ? "Update offer"
                      : "Save offer"}
                </button>
              </div>
            </form>
          ) : null}

          {offers.length === 0 && !showOfferForm ? (
            <div className="well" style={{ color: "var(--text-secondary)" }}>
              No offers defined yet. Add your first service offer to attach it
              to outreach sequences.
            </div>
          ) : (
            offers.map((offer) => (
              <div
                key={offer.id}
                className="well"
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "10px",
                  }}
                >
                  <div style={{ fontSize: "15px", fontWeight: 600 }}>
                    {offer.name}
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: "12.5px" }}
                      onClick={() => openEditOfferForm(offer)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: "12.5px", color: "var(--danger)" }}
                      onClick={() => void handleDeleteOffer(offer)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                <p
                  style={{
                    margin: 0,
                    fontSize: "13.5px",
                    color: "var(--text-secondary)",
                  }}
                >
                  {offer.summary}
                </p>
                {offer.targetServices.length > 0 ? (
                  <div className="chip-group" style={{ paddingTop: "2px" }}>
                    {offer.targetServices.map((svc) => (
                      <span
                        key={svc}
                        className="stage-badge"
                        style={{ fontSize: "12px" }}
                      >
                        {humanLabel("potentialService", svc)}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
