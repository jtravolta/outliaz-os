import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  workspaceApi,
  type CredentialKind,
  type MaskedCredential,
  type SessionContext,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceSummary,
} from "../api/client";

export interface SettingsModalProps {
  open: boolean;
  session: SessionContext;
  workspace: WorkspaceSummary;
  members: WorkspaceMember[];
  invitations: WorkspaceInvitation[];
  onClose: () => void;
  onWorkspaceUpdated: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
  onToast: (message: string) => void;
}

type SettingsTab = "workspace" | "team" | "integrations";

const CREDENTIAL_META: Array<{
  kind: CredentialKind;
  label: string;
  description: string;
  placeholder: string;
}> = [
  {
    kind: "RESEND_API_KEY",
    label: "Email API key",
    description: "Used to deliver outreach and inbox replies from your verified domain.",
    placeholder: "re_...",
  },
  {
    kind: "RESEND_WEBHOOK_SECRET",
    label: "Webhook signing secret",
    description: "Verifies inbound replies, open tracking, and bounce notices.",
    placeholder: "whsec_...",
  },
  {
    kind: "APIFY_TOKEN",
    label: "Scraper token",
    description: "Authorizes on-demand imports from your connected scraper datasets.",
    placeholder: "apify_api_...",
  },
  {
    kind: "WEBHOOK_INGEST_SECRET",
    label: "Lead ingest secret",
    description: "Signs incoming lead payloads pushed to your workspace ingest URL.",
    placeholder: "Enter shared signing secret",
  },
];

interface MemberDraft {
  senderName: string;
  senderEmail: string;
  role: WorkspaceRole;
}

export function SettingsModal({
  open,
  session,
  workspace,
  members,
  invitations,
  onClose,
  onWorkspaceUpdated,
  onLogout,
  onToast,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>("workspace");

  // Workspace & Delivery state
  const [name, setName] = useState(workspace.name);
  const [domain, setDomain] = useState(workspace.domain ?? "");
  const [inboundDomain, setInboundDomain] = useState(
    workspace.inboundDomain ?? "",
  );
  const [timezone, setTimezone] = useState(workspace.timezone || "UTC");
  const [sendWindowStart, setSendWindowStart] = useState(
    workspace.sendWindowStart || "08:30",
  );
  const [sendWindowEnd, setSendWindowEnd] = useState(
    workspace.sendWindowEnd || "17:30",
  );
  const [dailySendCap, setDailySendCap] = useState(
    String(workspace.dailySendCap),
  );
  const [hourlySendCap, setHourlySendCap] = useState(
    String(workspace.hourlySendCap),
  );
  const [sendingEnabled, setSendingEnabled] = useState(
    workspace.sendingEnabled,
  );
  const [savingWs, setSavingWs] = useState(false);

  // Team & Senders state
  const [memberDrafts, setMemberDrafts] = useState<Record<string, MemberDraft>>(
    {},
  );
  const [savingMemberId, setSavingMemberId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"MEMBER" | "ADMIN">("MEMBER");
  const [inviting, setInviting] = useState(false);

  // Integrations / Credentials state (OWNER only)
  const [credentials, setCredentials] = useState<
    Partial<Record<CredentialKind, MaskedCredential>>
  >({});
  const [credInputs, setCredInputs] = useState<
    Partial<Record<CredentialKind, string>>
  >({});
  const [credBusy, setCredBusy] = useState<CredentialKind | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isOwner = session.role === "OWNER";
  const canEditWorkspace = session.role === "OWNER" || session.role === "ADMIN";

  const loadCredentials = useCallback(async () => {
    if (!isOwner) return;
    try {
      const res = await workspaceApi.listCredentials();
      const map: Partial<Record<CredentialKind, MaskedCredential>> = {};
      for (const c of res.credentials) {
        map[c.kind] = c;
      }
      setCredentials(map);
    } catch {
      // Ignore if non-owner or unavailable
    }
  }, [isOwner]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setName(workspace.name);
    setDomain(workspace.domain ?? "");
    setInboundDomain(workspace.inboundDomain ?? "");
    setTimezone(workspace.timezone || "UTC");
    setSendWindowStart(workspace.sendWindowStart || "08:30");
    setSendWindowEnd(workspace.sendWindowEnd || "17:30");
    setDailySendCap(String(workspace.dailySendCap));
    setHourlySendCap(String(workspace.hourlySendCap));
    setSendingEnabled(workspace.sendingEnabled);

    const drafts: Record<string, MemberDraft> = {};
    for (const m of members) {
      drafts[m.id] = {
        senderName: m.senderName ?? "",
        senderEmail: m.senderEmail ?? "",
        role: m.role,
      };
    }
    setMemberDrafts(drafts);
    setCredInputs({});
    void loadCredentials();
  }, [open, workspace, members, loadCredentials]);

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

  if (!open) return null;

  async function handleSaveWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!canEditWorkspace) return;
    setSavingWs(true);
    setErrorMsg(null);
    try {
      const parsedDaily = Math.max(1, Number.parseInt(dailySendCap, 10) || 1);
      const parsedHourly = Math.max(1, Number.parseInt(hourlySendCap, 10) || 1);
      await workspaceApi.update({
        name: name.trim() || workspace.name,
        domain: domain.trim() || null,
        inboundDomain: inboundDomain.trim() || null,
        timezone: timezone.trim() || "UTC",
        sendWindowStart: sendWindowStart.trim() || "08:30",
        sendWindowEnd: sendWindowEnd.trim() || "17:30",
        dailySendCap: parsedDaily,
        hourlySendCap: parsedHourly,
        sendingEnabled,
      });
      await onWorkspaceUpdated();
      onToast("Workspace delivery settings saved");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : "Unable to save workspace settings.",
      );
    } finally {
      setSavingWs(false);
    }
  }

  async function handleSaveMember(member: WorkspaceMember) {
    const draft = memberDrafts[member.id];
    if (!draft) return;
    setSavingMemberId(member.id);
    setErrorMsg(null);
    try {
      await workspaceApi.updateMember(member.id, {
        senderName: draft.senderName.trim() || null,
        senderEmail: draft.senderEmail.trim() || null,
        role: isOwner ? draft.role : undefined,
      });
      await onWorkspaceUpdated();
      onToast(`Saved sender profile for ${member.name || member.email}`);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to update team seat.",
      );
    } finally {
      setSavingMemberId(null);
    }
  }

  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    setErrorMsg(null);
    try {
      await workspaceApi.invite({
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteEmail("");
      await onWorkspaceUpdated();
      onToast("Team invitation created");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to invite member.",
      );
    } finally {
      setInviting(false);
    }
  }

  async function handleSaveCredential(kind: CredentialKind) {
    const value = credInputs[kind]?.trim() ?? "";
    if (value.length < 4) {
      setErrorMsg("Enter a valid key or secret before saving.");
      return;
    }
    setCredBusy(kind);
    setErrorMsg(null);
    try {
      const res = await workspaceApi.putCredential(kind, value);
      setCredentials((prev) => ({ ...prev, [kind]: res.credential }));
      // Never retain plaintext in component state
      setCredInputs((prev) => ({ ...prev, [kind]: "" }));
      onToast("Encrypted credential saved");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to save credential.",
      );
    } finally {
      setCredBusy(null);
    }
  }

  async function handleDeleteCredential(kind: CredentialKind) {
    setCredBusy(kind);
    setErrorMsg(null);
    try {
      await workspaceApi.deleteCredential(kind);
      setCredentials((prev) => {
        const next = { ...prev };
        delete next[kind];
        return next;
      });
      onToast("Credential removed");
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to remove credential.",
      );
    } finally {
      setCredBusy(null);
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        id="settingsModal"
        className="detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Workspace settings"
      >
        <div className="modal-header">
          <div>
            <h2
              style={{
                margin: 0,
                fontSize: "21px",
                fontWeight: 600,
                letterSpacing: "-0.02em",
              }}
            >
              Workspace settings
            </h2>
            <div
              style={{
                fontSize: "13px",
                color: "var(--text-muted)",
                marginTop: "4px",
              }}
            >
              Signed in as {session.email} · {workspace.name}
            </div>
          </div>
          <button
            type="button"
            className="close-btn"
            onClick={onClose}
            aria-label="Close settings"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>

        <div
          className="settings-tabs"
          role="tablist"
          aria-label="Settings sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "workspace"}
            className={`settings-tab${tab === "workspace" ? " active" : ""}`}
            onClick={() => setTab("workspace")}
          >
            Workspace &amp; Delivery
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "team"}
            className={`settings-tab${tab === "team" ? " active" : ""}`}
            onClick={() => setTab("team")}
          >
            Team &amp; Senders
          </button>
          {isOwner ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === "integrations"}
              className={`settings-tab${tab === "integrations" ? " active" : ""}`}
              onClick={() => setTab("integrations")}
            >
              Integrations
            </button>
          ) : null}
        </div>

        <div className="settings-body">
          {errorMsg ? (
            <div className="inline-alert" role="alert">
              {errorMsg}
            </div>
          ) : null}

          {/* TAB 1: WORKSPACE & DELIVERY */}
          {tab === "workspace" ? (
            <form
              onSubmit={(e) => void handleSaveWorkspace(e)}
              style={{ display: "flex", flexDirection: "column", gap: "20px" }}
            >
              <div
                className="well"
                style={{ display: "flex", flexDirection: "column", gap: "14px" }}
              >
                <div className="field-grid-2">
                  <div>
                    <label htmlFor="ws-name" className="field-sublabel">
                      Workspace name
                    </label>
                    <input
                      id="ws-name"
                      type="text"
                      className="input input-sm"
                      disabled={!canEditWorkspace}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="ws-timezone" className="field-sublabel">
                      Workspace timezone
                    </label>
                    <input
                      id="ws-timezone"
                      type="text"
                      className="input input-sm"
                      disabled={!canEditWorkspace}
                      placeholder="Europe/London"
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-grid-2">
                  <div>
                    <label htmlFor="ws-domain" className="field-sublabel">
                      Sending domain
                    </label>
                    <input
                      id="ws-domain"
                      type="text"
                      className="input input-sm"
                      disabled={!canEditWorkspace}
                      placeholder="agency.com"
                      value={domain}
                      onChange={(e) => setDomain(e.target.value)}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="ws-inbound-domain"
                      className="field-sublabel"
                    >
                      Inbound reply domain
                    </label>
                    <input
                      id="ws-inbound-domain"
                      type="text"
                      className="input input-sm"
                      disabled={!canEditWorkspace}
                      placeholder="reply.agency.com"
                      value={inboundDomain}
                      onChange={(e) => setInboundDomain(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div
                className="well"
                style={{ display: "flex", flexDirection: "column", gap: "14px" }}
              >
                <div className="field-label" style={{ marginBottom: 0 }}>
                  <span>Delivery schedule &amp; safety caps</span>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Mon–Fri business window
                  </span>
                </div>

                <div className="field-grid-2">
                  <div>
                    <label htmlFor="ws-window-start" className="field-sublabel">
                      Send window start (HH:MM)
                    </label>
                    <input
                      id="ws-window-start"
                      type="text"
                      className="input input-sm tabular"
                      disabled={!canEditWorkspace}
                      value={sendWindowStart}
                      onChange={(e) => setSendWindowStart(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="ws-window-end" className="field-sublabel">
                      Send window end (HH:MM)
                    </label>
                    <input
                      id="ws-window-end"
                      type="text"
                      className="input input-sm tabular"
                      disabled={!canEditWorkspace}
                      value={sendWindowEnd}
                      onChange={(e) => setSendWindowEnd(e.target.value)}
                    />
                  </div>
                </div>

                <div className="field-grid-2">
                  <div>
                    <label htmlFor="ws-daily-cap" className="field-sublabel">
                      Daily send cap
                    </label>
                    <input
                      id="ws-daily-cap"
                      type="number"
                      min={1}
                      max={5000}
                      className="input input-sm tabular"
                      disabled={!canEditWorkspace}
                      value={dailySendCap}
                      onChange={(e) => setDailySendCap(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="ws-hourly-cap" className="field-sublabel">
                      Hourly send cap
                    </label>
                    <input
                      id="ws-hourly-cap"
                      type="number"
                      min={1}
                      max={500}
                      className="input input-sm tabular"
                      disabled={!canEditWorkspace}
                      value={hourlySendCap}
                      onChange={(e) => setHourlySendCap(e.target.value)}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "16px",
                    paddingTop: "12px",
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "14px", fontWeight: 600 }}>
                      Workspace email sending
                    </div>
                    <div
                      style={{ fontSize: "12.5px", color: "var(--text-muted)" }}
                    >
                      Master delivery switch. Pause at any time to halt all
                      scheduled outreach.
                    </div>
                  </div>
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "10px",
                      fontSize: "13.5px",
                      fontWeight: 500,
                      cursor: canEditWorkspace ? "pointer" : "not-allowed",
                    }}
                  >
                    <input
                      id="ws-sending-enabled"
                      type="checkbox"
                      checked={sendingEnabled}
                      disabled={!canEditWorkspace}
                      onChange={(e) => setSendingEnabled(e.target.checked)}
                    />
                    <span>{sendingEnabled ? "Enabled" : "Paused"}</span>
                  </label>
                </div>
              </div>

              {canEditWorkspace ? (
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={savingWs}
                  >
                    {savingWs ? "Saving…" : "Save delivery settings"}
                  </button>
                </div>
              ) : null}
            </form>
          ) : null}

          {/* TAB 2: TEAM & SENDERS */}
          {tab === "team" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
              <div
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <div className="field-label" style={{ marginBottom: 0 }}>
                  <span>Team members &amp; sender identities</span>
                  <span className="tabular" style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                    {members.length} {members.length === 1 ? "seat" : "seats"}
                  </span>
                </div>

                {members.map((member) => {
                  const draft = memberDrafts[member.id] ?? {
                    senderName: member.senderName ?? "",
                    senderEmail: member.senderEmail ?? "",
                    role: member.role,
                  };
                  return (
                    <div
                      key={member.id}
                      className="well"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "12px",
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
                          <div style={{ fontWeight: 600 }}>
                            {member.name || member.email}
                          </div>
                          <div
                            style={{
                              fontSize: "12.5px",
                              color: "var(--text-muted)",
                            }}
                          >
                            {member.email}
                          </div>
                        </div>
                        <span className="stage-badge">{member.role}</span>
                      </div>

                      <div className="field-grid-3">
                        <div>
                          <label
                            htmlFor={`sender-name-${member.id}`}
                            className="field-sublabel"
                          >
                            Sender name
                          </label>
                          <input
                            id={`sender-name-${member.id}`}
                            type="text"
                            className="input input-sm"
                            placeholder="e.g. Sam"
                            disabled={!canEditWorkspace}
                            value={draft.senderName}
                            onChange={(e) =>
                              setMemberDrafts((prev) => ({
                                ...prev,
                                [member.id]: {
                                  ...draft,
                                  senderName: e.target.value,
                                },
                              }))
                            }
                          />
                        </div>

                        <div>
                          <label
                            htmlFor={`sender-email-${member.id}`}
                            className="field-sublabel"
                          >
                            Sender email
                          </label>
                          <input
                            id={`sender-email-${member.id}`}
                            type="email"
                            className="input input-sm"
                            placeholder="sam@agency.com"
                            disabled={!canEditWorkspace}
                            value={draft.senderEmail}
                            onChange={(e) =>
                              setMemberDrafts((prev) => ({
                                ...prev,
                                [member.id]: {
                                  ...draft,
                                  senderEmail: e.target.value,
                                },
                              }))
                            }
                          />
                        </div>

                        <div>
                          <label
                            htmlFor={`member-role-${member.id}`}
                            className="field-sublabel"
                          >
                            Role
                          </label>
                          <select
                            id={`member-role-${member.id}`}
                            className="select select-sm"
                            style={{ width: "100%" }}
                            disabled={!isOwner}
                            value={draft.role}
                            onChange={(e) =>
                              setMemberDrafts((prev) => ({
                                ...prev,
                                [member.id]: {
                                  ...draft,
                                  role: e.target.value as WorkspaceRole,
                                },
                              }))
                            }
                          >
                            <option value="OWNER">Owner</option>
                            <option value="ADMIN">Admin</option>
                            <option value="MEMBER">Member</option>
                          </select>
                        </div>
                      </div>

                      {canEditWorkspace ? (
                        <div style={{ display: "flex", justifyContent: "flex-end" }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={savingMemberId === member.id}
                            onClick={() => void handleSaveMember(member)}
                          >
                            {savingMemberId === member.id
                              ? "Saving…"
                              : "Save seat"}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {canEditWorkspace ? (
                <form
                  onSubmit={(e) => void handleInviteMember(e)}
                  className="well"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                  }}
                >
                  <div style={{ fontSize: "14px", fontWeight: 600 }}>
                    Invite a team member
                  </div>
                  <div className="field-grid-2">
                    <div>
                      <label htmlFor="invite-email" className="field-sublabel">
                        Work email
                      </label>
                      <input
                        id="invite-email"
                        type="email"
                        className="input input-sm"
                        placeholder="colleague@agency.com"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="invite-role" className="field-sublabel">
                        Role
                      </label>
                      <select
                        id="invite-role"
                        className="select select-sm"
                        style={{ width: "100%" }}
                        value={inviteRole}
                        onChange={(e) =>
                          setInviteRole(e.target.value as "MEMBER" | "ADMIN")
                        }
                      >
                        <option value="MEMBER">Member</option>
                        <option value="ADMIN">Admin</option>
                      </select>
                    </div>
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={inviting || !inviteEmail.trim()}
                    >
                      {inviting ? "Sending invite…" : "Send invite"}
                    </button>
                  </div>
                </form>
              ) : null}

              {invitations.length > 0 ? (
                <div className="well">
                  <div
                    style={{
                      fontSize: "13px",
                      fontWeight: 600,
                      marginBottom: "8px",
                    }}
                  >
                    Pending invitations
                  </div>
                  {invitations.map((inv) => (
                    <div key={inv.id} className="gate-item">
                      <span>{inv.email}</span>
                      <span className="stage-badge">{inv.role}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB 3: INTEGRATIONS (OWNER ONLY) */}
          {tab === "integrations" && isOwner ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <p
                style={{
                  margin: 0,
                  fontSize: "13.5px",
                  color: "var(--text-secondary)",
                }}
              >
                Secrets are encrypted before storage and never shown in
                plaintext again. Save a new value at any time to rotate a key.
              </p>

              {CREDENTIAL_META.map((item) => {
                const stored = credentials[item.kind];
                const inputVal = credInputs[item.kind] ?? "";
                const busy = credBusy === item.kind;

                return (
                  <div
                    key={item.kind}
                    className="well"
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: "12px",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "10px",
                      }}
                    >
                      <div>
                        <div style={{ fontSize: "14.5px", fontWeight: 600 }}>
                          {item.label}
                        </div>
                        <div
                          style={{
                            fontSize: "12.5px",
                            color: "var(--text-muted)",
                            marginTop: "2px",
                          }}
                        >
                          {item.description}
                        </div>
                      </div>
                      {stored ? (
                        <span
                          className="stage-badge mono"
                          data-testid={`cred-preview-${item.kind}`}
                        >
                          <span
                            className="status-dot"
                            style={{ background: "var(--ok)" }}
                            aria-hidden="true"
                          />
                          {stored.maskedPreview}
                        </span>
                      ) : (
                        <span className="stage-badge">Not configured</span>
                      )}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "10px",
                        alignItems: "center",
                      }}
                    >
                      <label htmlFor={`cred-${item.kind}`} className="sr-only">
                        {item.label}
                      </label>
                      <input
                        id={`cred-${item.kind}`}
                        type="password"
                        autoComplete="off"
                        className="input input-sm"
                        style={{ flex: 1, minWidth: "220px" }}
                        placeholder={
                          stored
                            ? "Enter new secret to rotate…"
                            : item.placeholder
                        }
                        value={inputVal}
                        onChange={(e) =>
                          setCredInputs((prev) => ({
                            ...prev,
                            [item.kind]: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busy || inputVal.trim().length < 4}
                        onClick={() => void handleSaveCredential(item.kind)}
                      >
                        {busy ? "Saving…" : stored ? "Rotate" : "Save"}
                      </button>
                      {stored ? (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={busy}
                          onClick={() => void handleDeleteCredential(item.kind)}
                        >
                          Remove
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={() => void onLogout()}
          >
            Sign out
          </button>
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
