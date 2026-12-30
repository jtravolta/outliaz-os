import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  mailboxesApi,
  type MailboxOwnership,
  type MailboxRecord,
  type MailboxSharedAccessMode,
  type MailboxVisibility,
  type SessionContext,
  type WorkspaceDomainRecord,
  type WorkspaceMember,
} from "../api/client";
import { useGlideIndicator, usePresence } from "../lib/motion";

export interface ManageAddressesModalProps {
  open: boolean;
  initialTab?: "mine" | "team";
  session: SessionContext;
  members: WorkspaceMember[];
  mailboxes: MailboxRecord[];
  domains: WorkspaceDomainRecord[];
  onClose: () => void;
  onChanged: () => Promise<void> | void;
  onToast: (message: string) => void;
}

type ModalTab = "mine" | "team";

export function ManageAddressesModal({
  open,
  initialTab = "mine",
  session,
  members,
  mailboxes,
  domains,
  onClose,
  onChanged,
  onToast,
}: ManageAddressesModalProps) {
  const { mounted, phase } = usePresence(open, 220);
  const [tab, setTab] = useState<ModalTab>(initialTab);
  const [tabDir, setTabDir] = useState<"right" | "left">("right");
  const { containerRef: tabsRef, rect: tabRect } =
    useGlideIndicator<HTMLDivElement>(tab, [mounted]);
  const [editingId, setEditingId] = useState<string | "NEW" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncingDomains, setSyncingDomains] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Form fields
  const [localPart, setLocalPart] = useState("");
  const [selectedDomain, setSelectedDomain] = useState("");
  const [customEmail, setCustomEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [ownership, setOwnership] = useState<MailboxOwnership>("PERSONAL");
  const [ownerUserId, setOwnerUserId] = useState(session.userId);
  const [visibility, setVisibility] = useState<MailboxVisibility>("TEAM");
  const [sharedAccessMode, setSharedAccessMode] =
    useState<MailboxSharedAccessMode>("ALL_MEMBERS");
  const [sharedMemberIds, setSharedMemberIds] = useState<string[]>([]);
  const [dailySendCap, setDailySendCap] = useState("40");
  const [signatureText, setSignatureText] = useState("");

  const isAdmin = session.role === "OWNER" || session.role === "ADMIN";
  const activeMembers = useMemo(
    () => members.filter((m) => m.status === "ACTIVE"),
    [members],
  );

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setEditingId(null);
    setErrorMsg(null);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (editingId) {
          setEditingId(null);
        } else {
          onClose();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, editingId, onClose]);

  if (!mounted) return null;

  const editingMailbox =
    editingId && editingId !== "NEW"
      ? mailboxes.find((m) => m.id === editingId) ?? null
      : null;

  function startAdd() {
    setErrorMsg(null);
    setEditingId("NEW");
    setLocalPart("");
    setSelectedDomain(domains[0]?.domain ?? "");
    setCustomEmail("");
    setDisplayName(session.name || "");
    setOwnership(tab === "team" && isAdmin ? "SHARED" : "PERSONAL");
    setOwnerUserId(session.userId);
    setVisibility("TEAM");
    setSharedAccessMode("ALL_MEMBERS");
    setSharedMemberIds([session.userId]);
    setDailySendCap("40");
    setSignatureText("");
  }

  function startEdit(mb: MailboxRecord) {
    setErrorMsg(null);
    setEditingId(mb.id);
    const [lp, dom] = mb.email.split("@");
    setLocalPart(lp ?? "");
    setSelectedDomain(dom ?? domains[0]?.domain ?? "");
    setCustomEmail(mb.email);
    setDisplayName(mb.displayName);
    setOwnership(mb.ownership);
    setOwnerUserId(mb.ownerUserId ?? session.userId);
    setVisibility(mb.visibility);
    setSharedAccessMode(mb.sharedAccessMode);
    setSharedMemberIds(mb.sharedMemberIds);
    setDailySendCap(String(mb.dailySendCap));
    setSignatureText(mb.signatureText ?? "");
  }

  async function handleSyncDomains() {
    setSyncingDomains(true);
    setErrorMsg(null);
    try {
      const res = await mailboxesApi.syncDomains();
      await onChanged();
      onToast(
        res.syncedCount > 0
          ? `Synced ${res.syncedCount} verified domain${res.syncedCount === 1 ? "" : "s"} from Resend`
          : "No verified domains found in Resend",
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to sync Resend domains.",
      );
    } finally {
      setSyncingDomains(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusyId(editingId ?? "NEW");
    setErrorMsg(null);
    const cap = Math.max(
      1,
      Math.min(1000, Number.parseInt(dailySendCap, 10) || 40),
    );

    try {
      if (editingId === "NEW") {
        const email =
          domains.length > 0
            ? `${localPart.trim().toLowerCase()}@${selectedDomain || domains[0].domain}`
            : customEmail.trim().toLowerCase();

        await mailboxesApi.create({
          email,
          displayName: displayName.trim(),
          ownership,
          ownerUserId: ownership === "PERSONAL" ? ownerUserId : null,
          visibility: ownership === "PERSONAL" ? visibility : "TEAM",
          sharedAccessMode:
            ownership === "SHARED" ? sharedAccessMode : "ALL_MEMBERS",
          sharedMemberIds:
            ownership === "SHARED" && sharedAccessMode === "SELECTED"
              ? sharedMemberIds
              : undefined,
          dailySendCap: cap,
          signatureText: signatureText.trim() || null,
        });
        onToast(`Added ${email}`);
      } else if (editingMailbox) {
        await mailboxesApi.update(editingMailbox.id, {
          displayName: displayName.trim(),
          dailySendCap: cap,
          signatureText: signatureText.trim() || null,
          ...(editingMailbox.ownership === "PERSONAL"
            ? {
                visibility,
                ...(isAdmin ? { ownerUserId } : {}),
              }
            : {
                sharedAccessMode,
                sharedMemberIds:
                  sharedAccessMode === "SELECTED" ? sharedMemberIds : [],
              }),
        });
        onToast(`Updated ${editingMailbox.email}`);
      }

      setEditingId(null);
      await onChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to save address.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleTogglePause(mb: MailboxRecord) {
    setBusyId(mb.id);
    setErrorMsg(null);
    try {
      const nextStatus = mb.status === "PAUSED" ? "ACTIVE" : "PAUSED";
      await mailboxesApi.update(mb.id, { status: nextStatus });
      await onChanged();
      onToast(`${mb.email} ${nextStatus === "PAUSED" ? "paused" : "resumed"}`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to update address.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetDefault(mb: MailboxRecord) {
    setBusyId(mb.id);
    setErrorMsg(null);
    try {
      await mailboxesApi.update(mb.id, { isDefault: true });
      await onChanged();
      onToast(`${mb.email} set as default`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to set default.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(mb: MailboxRecord) {
    setBusyId(mb.id);
    setErrorMsg(null);
    try {
      await mailboxesApi.remove(mb.id);
      await onChanged();
      onToast(`Removed ${mb.email}`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to remove address.",
      );
    } finally {
      setBusyId(null);
    }
  }

  const displayedList =
    tab === "mine"
      ? mailboxes.filter(
          (m) => m.ownership === "PERSONAL" && m.ownerUserId === session.userId,
        )
      : mailboxes.filter(
          (m) =>
            m.ownership === "SHARED" ||
            (m.ownership === "PERSONAL" && m.ownerUserId !== session.userId),
        );

  const canAddHere = tab === "mine" || isAdmin;

  return (
    <div
      className="modal-backdrop"
      data-state={phase}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="manageAddressesModal"
        className="detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Manage email addresses"
      >
        <div className="modal-header">
          <div>
            <h2
              style={{
                margin: 0,
                fontSize: "20px",
                fontWeight: 600,
                letterSpacing: "-0.02em",
              }}
            >
              Email addresses &amp; mailboxes
            </h2>
            <p
              style={{
                margin: "4px 0 0",
                fontSize: "13px",
                color: "var(--text-muted)",
              }}
            >
              {isAdmin
                ? "Manage personal addresses, shared team mailboxes, daily caps, and verified Resend domains."
                : "Add and configure your personal sending addresses on verified workspace domains."}
            </p>
          </div>
          <button
            type="button"
            className="close-btn"
            onClick={onClose}
            aria-label="Close address manager"
          >
            ✕
          </button>
        </div>

        <div
          ref={tabsRef}
          className="settings-tabs"
          data-has-glide="true"
          role="tablist"
        >
          {tabRect.visible ? (
            <span
              className="o-tab-indicator"
              data-instant={tabRect.instant ? "true" : "false"}
              style={{
                transform: `translateX(${tabRect.x}px)`,
                width: `${tabRect.width}px`,
              }}
              aria-hidden="true"
            />
          ) : null}
          <button
            type="button"
            role="tab"
            data-glide-key="mine"
            aria-selected={tab === "mine"}
            className={`settings-tab${tab === "mine" ? " active" : ""}`}
            onClick={() => {
              if (tab !== "mine") {
                setTabDir("left");
                setTab("mine");
              }
              setEditingId(null);
            }}
          >
            My Addresses
          </button>
          <button
            type="button"
            role="tab"
            data-glide-key="team"
            aria-selected={tab === "team"}
            className={`settings-tab${tab === "team" ? " active" : ""}`}
            onClick={() => {
              if (tab !== "team") {
                setTabDir("right");
                setTab("team");
              }
              setEditingId(null);
            }}
          >
            Team &amp; Shared
          </button>
        </div>

        <div
          key={`${tab}-${editingId ?? "list"}`}
          className={`settings-body ${tabDir === "right" ? "o-slide-right" : "o-slide-left"}`}
        >
          {errorMsg ? (
            <div className="inline-alert" role="alert">
              {errorMsg}
            </div>
          ) : null}

          <div className="domain-strip">
            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span
                className="mono"
                style={{
                  fontSize: "10.5px",
                  color: "var(--text-muted)",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                Verified Resend Domains
              </span>
              <div className="domain-chips">
                {domains.length > 0 ? (
                  domains.map((d) => (
                    <span key={d.id} className="mini-tag ok">
                      <span
                        className="status-dot"
                        style={{ background: "var(--ok)" }}
                        aria-hidden="true"
                      />
                      {d.domain}
                      {d.receivingEnabled ? " · Send + Receive" : " · Sending"}
                    </span>
                  ))
                ) : (
                  <span style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                    No domains synced yet — configure a sending domain in Settings or sync from Resend.
                  </span>
                )}
              </div>
            </div>
            {isAdmin ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={syncingDomains}
                onClick={() => void handleSyncDomains()}
              >
                {syncingDomains ? "Syncing…" : "Sync from Resend"}
              </button>
            ) : null}
          </div>

          {editingId ? (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="well"
              style={{ display: "flex", flexDirection: "column", gap: "16px" }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                }}
              >
                <div style={{ fontSize: "15px", fontWeight: 600 }}>
                  {editingId === "NEW"
                    ? "Add email address"
                    : `Edit ${editingMailbox?.email ?? ""}`}
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setEditingId(null)}
                >
                  ← Back to list
                </button>
              </div>

              <div className="field-grid-2">
                <div>
                  <label htmlFor="mb-email-local" className="field-sublabel">
                    Email address
                  </label>
                  {domains.length > 0 ? (
                    <div className="email-split">
                      <input
                        id="mb-email-local"
                        className="input input-sm mono"
                        placeholder="e.g. khalid or sales"
                        value={localPart}
                        disabled={editingId !== "NEW"}
                        onChange={(e) => setLocalPart(e.target.value)}
                        required
                      />
                      <span className="mono" style={{ color: "var(--text-muted)" }}>
                        @
                      </span>
                      <select
                        aria-label="Verified domain"
                        className="select select-sm mono"
                        value={selectedDomain}
                        disabled={editingId !== "NEW"}
                        onChange={(e) => setSelectedDomain(e.target.value)}
                      >
                        {domains.map((d) => (
                          <option key={d.id} value={d.domain}>
                            {d.domain}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <input
                      id="mb-email-local"
                      type="email"
                      className="input input-sm mono"
                      placeholder="name@yourdomain.com"
                      value={customEmail}
                      disabled={editingId !== "NEW"}
                      onChange={(e) => setCustomEmail(e.target.value)}
                      required
                    />
                  )}
                </div>

                <div>
                  <label htmlFor="mb-display-name" className="field-sublabel">
                    Sender display name
                  </label>
                  <input
                    id="mb-display-name"
                    className="input input-sm"
                    placeholder="e.g. Khalid Yasin"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="field-grid-2">
                <div>
                  <label htmlFor="mb-ownership" className="field-sublabel">
                    Mailbox type
                  </label>
                  <select
                    id="mb-ownership"
                    className="select select-sm"
                    style={{ width: "100%" }}
                    value={ownership}
                    disabled={!isAdmin || editingId !== "NEW"}
                    onChange={(e) =>
                      setOwnership(e.target.value as MailboxOwnership)
                    }
                  >
                    <option value="PERSONAL">Personal (1 team member)</option>
                    <option value="SHARED">Shared team mailbox</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="mb-daily-cap" className="field-sublabel">
                    Daily send cap
                  </label>
                  <input
                    id="mb-daily-cap"
                    type="number"
                    min={1}
                    max={1000}
                    className="input input-sm tabular"
                    value={dailySendCap}
                    onChange={(e) => setDailySendCap(e.target.value)}
                    required
                  />
                </div>
              </div>

              {ownership === "PERSONAL" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  {isAdmin ? (
                    <div>
                      <label htmlFor="mb-owner-seat" className="field-sublabel">
                        Owner seat
                      </label>
                      <select
                        id="mb-owner-seat"
                        className="select select-sm"
                        style={{ width: "100%" }}
                        value={ownerUserId}
                        onChange={(e) => setOwnerUserId(e.target.value)}
                      >
                        {activeMembers.map((m) => (
                          <option key={m.userId} value={m.userId}>
                            {m.name || m.email} ({m.role})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "8px",
                      fontSize: "13px",
                      color: "var(--text-secondary)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={visibility === "PRIVATE"}
                      onChange={(e) =>
                        setVisibility(e.target.checked ? "PRIVATE" : "TEAM")
                      }
                    />
                    <span>
                      <strong style={{ color: "var(--text-primary)" }}>
                        Private mailbox
                      </strong>{" "}
                      — hide conversations on this address from other teammates
                    </span>
                  </label>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  <div>
                    <label htmlFor="mb-shared-mode" className="field-sublabel">
                      Who can view &amp; reply from this shared mailbox?
                    </label>
                    <select
                      id="mb-shared-mode"
                      className="select select-sm"
                      style={{ width: "100%" }}
                      value={sharedAccessMode}
                      onChange={(e) =>
                        setSharedAccessMode(
                          e.target.value as MailboxSharedAccessMode,
                        )
                      }
                    >
                      <option value="ALL_MEMBERS">All active workspace members</option>
                      <option value="SELECTED">Selected team members only</option>
                    </select>
                  </div>
                  {sharedAccessMode === "SELECTED" ? (
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "12px",
                        padding: "10px 12px",
                        background: "var(--bg-surface)",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: "8px",
                      }}
                    >
                      {activeMembers.map((m) => {
                        const checked = sharedMemberIds.includes(m.userId);
                        return (
                          <label
                            key={m.userId}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px",
                              fontSize: "12.5px",
                              color: "var(--text-secondary)",
                              cursor: "pointer",
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setSharedMemberIds((prev) =>
                                  e.target.checked
                                    ? Array.from(new Set([...prev, m.userId]))
                                    : prev.filter((id) => id !== m.userId),
                                );
                              }}
                            />
                            <span>{m.name || m.email}</span>
                          </label>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              )}

              <div>
                <label htmlFor="mb-signature" className="field-sublabel">
                  Per-address signature
                </label>
                <textarea
                  id="mb-signature"
                  rows={3}
                  className="textarea"
                  placeholder={"Best,\nYour Name · Agency"}
                  value={signatureText}
                  onChange={(e) => setSignatureText(e.target.value)}
                />
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px" }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setEditingId(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busyId !== null}
                >
                  {busyId ? "Saving…" : editingId === "NEW" ? "Add address" : "Save changes"}
                </button>
              </div>
            </form>
          ) : (
            <>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                  flexWrap: "wrap",
                }}
              >
                <span style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                  {tab === "mine"
                    ? `You have ${displayedList.length} personal sending address${displayedList.length === 1 ? "" : "es"}.`
                    : "Workspace shared mailboxes and team-visible addresses."}
                </span>
                {canAddHere ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={startAdd}
                  >
                    + Add address
                  </button>
                ) : null}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {displayedList.length === 0 ? (
                  <div
                    className="well"
                    style={{ textAlign: "center", color: "var(--text-muted)" }}
                  >
                    No addresses configured in this section yet.
                  </div>
                ) : (
                  displayedList.map((mb) => {
                    const pct = Math.min(
                      100,
                      Math.round(
                        (mb.sentToday / Math.max(1, mb.dailySendCap)) * 100,
                      ),
                    );
                    const remaining = Math.max(0, mb.dailySendCap - mb.sentToday);
                    const dotColor =
                      mb.status === "PAUSED"
                        ? "var(--text-muted)"
                        : remaining === 0
                          ? "var(--danger)"
                          : "var(--ok)";
                    const fillClass =
                      mb.status === "PAUSED"
                        ? " paused"
                        : pct >= 100
                          ? " full"
                          : pct >= 80
                            ? " warn"
                            : "";

                    return (
                      <div key={mb.id} className="addr-card">
                        <div className="addr-card-top">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "8px",
                                flexWrap: "wrap",
                              }}
                            >
                              <span
                                className="status-dot"
                                style={{ background: dotColor }}
                                aria-hidden="true"
                              />
                              <span
                                className="mono"
                                style={{
                                  fontSize: "13.5px",
                                  fontWeight: 600,
                                  color: "var(--text-primary)",
                                }}
                              >
                                {mb.email}
                              </span>
                              {mb.isDefault && mb.ownership === "PERSONAL" ? (
                                <span className="mini-tag ok">Default</span>
                              ) : null}
                              {mb.ownership === "SHARED" ? (
                                <span className="mini-tag shared">Shared</span>
                              ) : mb.visibility === "PRIVATE" ? (
                                <span className="mini-tag private">Private</span>
                              ) : (
                                <span className="mini-tag">Team-visible</span>
                              )}
                              {mb.status === "PAUSED" ? (
                                <span className="mini-tag paused">Paused</span>
                              ) : null}
                            </div>
                            <div
                              style={{
                                fontSize: "12.5px",
                                color: "var(--text-muted)",
                                marginTop: "4px",
                              }}
                            >
                              {mb.displayName} ·{" "}
                              {mb.ownership === "SHARED"
                                ? mb.sharedAccessMode === "ALL_MEMBERS"
                                  ? "Access: All active members"
                                  : `Access: ${mb.sharedMemberIds.length} selected member${mb.sharedMemberIds.length === 1 ? "" : "s"}`
                                : `Owner: ${mb.ownerName || "Seat member"}`}
                            </div>
                          </div>

                          <div className="addr-card-actions">
                            {mb.canManage &&
                            mb.ownership === "PERSONAL" &&
                            !mb.isDefault ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                disabled={busyId === mb.id}
                                onClick={() => void handleSetDefault(mb)}
                              >
                                Set default
                              </button>
                            ) : null}
                            {mb.canManage ? (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={busyId === mb.id}
                                  onClick={() => void handleTogglePause(mb)}
                                >
                                  {mb.status === "PAUSED" ? "Resume" : "Pause"}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={busyId === mb.id}
                                  onClick={() => startEdit(mb)}
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  disabled={busyId === mb.id}
                                  onClick={() => void handleDelete(mb)}
                                >
                                  Remove
                                </button>
                              </>
                            ) : (
                              <span className="mini-tag">View only</span>
                            )}
                          </div>
                        </div>

                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "12px",
                          }}
                        >
                          <div className="cap-track" style={{ height: "4px" }}>
                            <div
                              className={`cap-fill${fillClass}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="cap-text tabular">
                            {mb.sentToday} / {mb.dailySendCap} sent today
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>

        <div className="modal-footer">
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            Per-address daily caps protect domain reputation alongside workspace caps.
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
