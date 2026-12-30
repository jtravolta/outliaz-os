import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  workspaceApi,
  type CredentialKind,
  type IntegrationCheckResult,
  type InvitationStatus,
  type MaskedCredential,
  type SessionContext,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
  type WorkspaceSummary,
} from "../api/client";
import { useGlideIndicator, usePresence } from "../lib/motion";

function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(iso)
    ? `${iso.replace(" ", "T")}Z`
    : iso;
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

const INVITATION_STATUS_META: Record<
  InvitationStatus,
  { label: string; dot: string }
> = {
  PENDING: { label: "Pending", dot: "var(--warn)" },
  ACCEPTED: { label: "Accepted", dot: "var(--ok)" },
  REVOKED: { label: "Revoked", dot: "var(--danger)" },
  EXPIRED: { label: "Expired", dot: "var(--text-muted)" },
};

function formatInvitationDateLine(inv: WorkspaceInvitation): string {
  const invited = formatShortDate(inv.createdAt);
  const parts: string[] = [];
  if (invited) parts.push(`Invited ${invited}`);
  if (inv.status === "ACCEPTED") {
    const accepted = formatShortDate(inv.acceptedAt);
    if (accepted) parts.push(`Accepted ${accepted}`);
  } else if (inv.status === "REVOKED") {
    const revoked = formatShortDate(inv.revokedAt);
    if (revoked) parts.push(`Revoked ${revoked}`);
  } else if (inv.status === "EXPIRED") {
    const expired = formatShortDate(inv.expiresAt);
    if (expired) parts.push(`Expired ${expired}`);
  } else {
    const expires = formatShortDate(inv.expiresAt);
    if (expires) parts.push(`Expires ${expires}`);
  }
  return parts.join(" · ");
}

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
const SETTINGS_TAB_ORDER: SettingsTab[] = ["workspace", "team", "integrations"];

interface CredentialMeta {
  kind: CredentialKind;
  provider: string;
  label: string;
  description: string;
  placeholder: string;
  formatHint: string;
  steps: string[];
  dashboardUrl?: string;
  dashboardLabel?: string;
  endpointLabel?: string;
  buildEndpoint?: (origin: string, workspaceId: string) => string;
  eventChips?: string[];
  note?: string;
  canGenerate?: boolean;
}

const CREDENTIAL_META: CredentialMeta[] = [
  {
    kind: "RESEND_API_KEY",
    provider: "Resend",
    label: "Email API key",
    description:
      "Delivers outreach, inbox replies, and team sign-in links from your verified domain.",
    placeholder: "re_...",
    formatHint: "Starts with re_",
    steps: [
      "Open Resend → API Keys and click Create API Key.",
      "Choose Full access (required to read inbound reply bodies) or Sending access scoped to your verified domain.",
      "Copy the generated re_... key and paste it below.",
    ],
    dashboardUrl: "https://resend.com/api-keys",
    dashboardLabel: "Open Resend API Keys",
    note: "Required for live email sending and login-form magic links.",
  },
  {
    kind: "RESEND_WEBHOOK_SECRET",
    provider: "Resend",
    label: "Webhook signing secret",
    description:
      "Verifies inbound replies, open & click tracking, and bounce or complaint notices.",
    placeholder: "whsec_...",
    formatHint: "Starts with whsec_",
    steps: [
      "Open Resend → Webhooks and click Add Webhook.",
      "Paste your workspace webhook URL below and subscribe to the email events shown.",
      "Copy the Signing Secret (whsec_...) from the webhook details page and save it here.",
    ],
    dashboardUrl: "https://resend.com/webhooks",
    dashboardLabel: "Open Resend Webhooks",
    endpointLabel: "Workspace webhook URL",
    buildEndpoint: (origin, workspaceId) =>
      `${origin}/webhooks/resend/${workspaceId}`,
    eventChips: [
      "email.sent",
      "email.delivered",
      "email.opened",
      "email.clicked",
      "email.bounced",
      "email.complained",
      "email.received",
    ],
  },
  {
    kind: "APIFY_TOKEN",
    provider: "Apify",
    label: "Scraper token",
    description:
      "Authorizes on-demand lead imports from your connected Apify actor runs and datasets.",
    placeholder: "apify_api_...",
    formatHint: "Starts with apify_api_",
    steps: [
      "Open Apify Console → Settings → Integrations.",
      "Copy your Personal API token (apify_api_...) or create a scoped token.",
      "Paste it below to trigger dataset syncs from the Sourcing tab.",
    ],
    dashboardUrl: "https://console.apify.com/settings/integrations",
    dashboardLabel: "Open Apify Integrations",
    note: "Optional — only needed if you import leads directly from Apify.",
  },
  {
    kind: "WEBHOOK_INGEST_SECRET",
    provider: "Custom webhook",
    label: "Lead ingest secret",
    description:
      "Authenticates JSON lead payloads pushed from n8n, Zapier, Make, or custom scripts.",
    placeholder: "Enter or generate a shared secret",
    formatHint: "32+ char shared secret",
    steps: [
      "Generate a strong shared secret below (or paste your own) and click Save.",
      "Configure your automation tool to POST JSON leads to your workspace ingest URL.",
      "Sign the raw JSON body with HMAC-SHA256 using this secret and send it in the x-outliaz-signature header (sha256=<hex>).",
    ],
    endpointLabel: "Workspace lead ingest URL",
    buildEndpoint: (origin, workspaceId) =>
      `${origin}/api/ingest/leads/${workspaceId}`,
    canGenerate: true,
    note: "Optional — only needed for automated external lead pushes.",
  },
];

function renderCredentialIcon(kind: CredentialKind) {
  switch (kind) {
    case "RESEND_API_KEY":
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M22 2 11 13" />
          <path d="M22 2 15 22l-4-9-9-4 20-7Z" />
        </svg>
      );
    case "RESEND_WEBHOOK_SECRET":
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "APIFY_TOKEN":
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m12 2 10 5-10 5L2 7l10-5Z" />
          <path d="m2 17 10 5 10-5" />
          <path d="m2 12 10 5 10-5" />
        </svg>
      );
    case "WEBHOOK_INGEST_SECRET":
      return (
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3v12" />
          <path d="m8 11 4 4 4-4" />
          <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
      );
  }
}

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
  const { mounted, phase } = usePresence(open, 220);
  const [tab, setTab] = useState<SettingsTab>("workspace");
  const [tabDir, setTabDir] = useState<"right" | "left">("right");
  const isOwner = session.role === "OWNER";
  const canEditWorkspace = session.role === "OWNER" || session.role === "ADMIN";
  const { containerRef: tabsRef, rect: tabRect } =
    useGlideIndicator<HTMLDivElement>(tab, [mounted, isOwner]);

  const selectTab = useCallback(
    (next: SettingsTab) => {
      if (next === tab) return;
      const curIdx = SETTINGS_TAB_ORDER.indexOf(tab);
      const nextIdx = SETTINGS_TAB_ORDER.indexOf(next);
      setTabDir(nextIdx >= curIdx ? "right" : "left");
      setTab(next);
    },
    [tab],
  );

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
  const [busyInvite, setBusyInvite] = useState<{
    id: string;
    action: "resend" | "revoke" | "delete";
  } | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Integrations / Credentials state (OWNER only)
  const [credentials, setCredentials] = useState<
    Partial<Record<CredentialKind, MaskedCredential>>
  >({});
  const [credInputs, setCredInputs] = useState<
    Partial<Record<CredentialKind, string>>
  >({});
  const [credBusy, setCredBusy] = useState<CredentialKind | null>(null);
  const [openHelp, setOpenHelp] = useState<CredentialKind | null>(null);
  const [copiedKind, setCopiedKind] = useState<CredentialKind | null>(null);
  const [testingIntegrations, setTestingIntegrations] = useState(false);
  const [integrationChecks, setIntegrationChecks] = useState<
    IntegrationCheckResult[] | null
  >(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
    setOpenHelp(null);
    setCopiedKind(null);
    setIntegrationChecks(null);
    void loadCredentials();
  }, [open, workspace, members, loadCredentials]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (openHelp) {
          setOpenHelp(null);
        } else {
          onClose();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, openHelp, onClose]);

  if (!mounted) return null;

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
      const res = await workspaceApi.invite({
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteEmail("");
      setInviteError(null);
      await onWorkspaceUpdated();
      if (res.emailSent) {
        onToast(`Invitation email sent to ${res.invitation.email}`);
      } else {
        setInviteError(
          res.emailError ||
            "Invitation saved, but the invite email could not be sent.",
        );
        onToast("Invitation saved — email delivery failed");
      }
    } catch (err) {
      setInviteError(
        err instanceof ApiError ? err.message : "Unable to invite member.",
      );
    } finally {
      setInviting(false);
    }
  }

  async function handleResendInvite(inv: WorkspaceInvitation) {
    if (busyInvite) return;
    setBusyInvite({ id: inv.id, action: "resend" });
    setInviteError(null);
    try {
      const res = await workspaceApi.resendInvite(inv.id);
      await onWorkspaceUpdated();
      if (res.emailSent) {
        onToast(`Invitation resent to ${inv.email}`);
      } else {
        setInviteError(
          res.emailError || `Could not resend invitation email to ${inv.email}.`,
        );
      }
    } catch (err) {
      setInviteError(
        err instanceof ApiError
          ? err.message
          : "Unable to resend invitation.",
      );
    } finally {
      setBusyInvite(null);
    }
  }

  async function handleRevokeInvite(inv: WorkspaceInvitation) {
    if (busyInvite) return;
    setBusyInvite({ id: inv.id, action: "revoke" });
    setInviteError(null);
    try {
      await workspaceApi.revokeInvite(inv.id);
      await onWorkspaceUpdated();
      onToast(`Revoked invitation for ${inv.email}`);
    } catch (err) {
      setInviteError(
        err instanceof ApiError
          ? err.message
          : "Unable to revoke invitation.",
      );
    } finally {
      setBusyInvite(null);
    }
  }

  async function handleDeleteInvite(inv: WorkspaceInvitation) {
    if (busyInvite) return;
    setBusyInvite({ id: inv.id, action: "delete" });
    setInviteError(null);
    try {
      await workspaceApi.deleteInvite(inv.id);
      await onWorkspaceUpdated();
      onToast(`Deleted invitation for ${inv.email}`);
    } catch (err) {
      setInviteError(
        err instanceof ApiError
          ? err.message
          : "Unable to delete invitation.",
      );
    } finally {
      setBusyInvite(null);
    }
  }

  async function handleTestIntegrations() {
    setTestingIntegrations(true);
    setErrorMsg(null);
    try {
      const res = await workspaceApi.testIntegrations();
      setIntegrationChecks(res.checks);
      const errCount = res.checks.filter((c) => c.status === "error").length;
      onToast(
        errCount === 0
          ? "Integration checks completed"
          : `${errCount} integration check${errCount === 1 ? "" : "s"} reported an issue`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : "Unable to run integration checks.",
      );
    } finally {
      setTestingIntegrations(false);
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
      data-state={phase}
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
          ref={tabsRef}
          className="settings-tabs"
          data-has-glide="true"
          role="tablist"
          aria-label="Settings sections"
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
            data-glide-key="workspace"
            aria-selected={tab === "workspace"}
            className={`settings-tab${tab === "workspace" ? " active" : ""}`}
            onClick={() => selectTab("workspace")}
          >
            Workspace &amp; Delivery
          </button>
          <button
            type="button"
            role="tab"
            data-glide-key="team"
            aria-selected={tab === "team"}
            className={`settings-tab${tab === "team" ? " active" : ""}`}
            onClick={() => selectTab("team")}
          >
            Team &amp; Senders
          </button>
          {isOwner ? (
            <button
              type="button"
              role="tab"
              data-glide-key="integrations"
              aria-selected={tab === "integrations"}
              className={`settings-tab${tab === "integrations" ? " active" : ""}`}
              onClick={() => selectTab("integrations")}
            >
              Integrations
            </button>
          ) : null}
        </div>

        <div
          key={tab}
          className={`settings-body ${tabDir === "right" ? "o-slide-right" : "o-slide-left"}`}
        >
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
                      Inbound reply domain (optional)
                    </label>
                    <input
                      id="ws-inbound-domain"
                      type="text"
                      className="input input-sm"
                      disabled={!canEditWorkspace}
                      placeholder="Leave blank if sending domain receives mail"
                      value={inboundDomain}
                      onChange={(e) => setInboundDomain(e.target.value)}
                    />
                    <div
                      style={{
                        fontSize: "11.5px",
                        color: "var(--text-muted)",
                        marginTop: "5px",
                      }}
                    >
                      Domain hostname only (e.g. <span className="mono">reply.agency.com</span>), not an email address. Leave blank when Resend Receiving is verified on your sending domain.
                    </div>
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
                  <div>
                    <div style={{ fontSize: "14px", fontWeight: 600 }}>
                      Invite a team member
                    </div>
                    <p
                      style={{
                        margin: "4px 0 0",
                        fontSize: "12.5px",
                        color: "var(--text-muted)",
                      }}
                    >
                      We&apos;ll email an invitation link, and they can sign in
                      with Google or an email sign-in link using that address.
                      Revoking an invite immediately blocks sign-in.
                    </p>
                  </div>
                  {inviteError ? (
                    <div className="inline-alert" role="alert">
                      {inviteError}
                    </div>
                  ) : null}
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
                        disabled={inviting}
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
                        disabled={inviting}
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
                    Invitations ({invitations.length})
                  </div>
                  {!canEditWorkspace && inviteError ? (
                    <div
                      className="inline-alert"
                      role="alert"
                      style={{ marginBottom: "8px" }}
                    >
                      {inviteError}
                    </div>
                  ) : null}
                  {invitations.map((inv) => {
                    const statusInfo = INVITATION_STATUS_META[inv.status];
                    const dateLine = formatInvitationDateLine(inv);
                    const isAnyBusy = busyInvite !== null;
                    const isResendingThis =
                      busyInvite?.id === inv.id &&
                      busyInvite.action === "resend";
                    const isRevokingThis =
                      busyInvite?.id === inv.id &&
                      busyInvite.action === "revoke";
                    const isDeletingThis =
                      busyInvite?.id === inv.id &&
                      busyInvite.action === "delete";
                    return (
                      <div
                        key={inv.id}
                        className="gate-item"
                        style={{ alignItems: "center" }}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              minWidth: 0,
                            }}
                          >
                            <span
                              style={{
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                fontWeight: 500,
                              }}
                              title={inv.email}
                            >
                              {inv.email}
                            </span>
                            <span className="cred-provider-pill">
                              {inv.role}
                            </span>
                          </div>
                          {dateLine ? (
                            <div
                              style={{
                                fontSize: "12px",
                                color: "var(--text-muted)",
                                marginTop: "2px",
                              }}
                            >
                              {dateLine}
                            </div>
                          ) : null}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "8px",
                            flexShrink: 0,
                          }}
                        >
                          <span className="stage-badge">
                            <span
                              className="status-dot"
                              style={{ background: statusInfo.dot }}
                              aria-hidden="true"
                            />
                            {statusInfo.label}
                          </span>
                          {canEditWorkspace ? (
                            <>
                              {inv.status === "PENDING" ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    disabled={isAnyBusy}
                                    onClick={() => void handleResendInvite(inv)}
                                  >
                                    {isResendingThis ? "Sending…" : "Resend"}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    disabled={isAnyBusy}
                                    onClick={() => void handleRevokeInvite(inv)}
                                  >
                                    {isRevokingThis ? "Revoking…" : "Revoke"}
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                title="Remove from list"
                                disabled={isAnyBusy}
                                onClick={() => void handleDeleteInvite(inv)}
                              >
                                {isDeletingThis ? "Deleting…" : "Delete"}
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* TAB 3: INTEGRATIONS (OWNER ONLY) */}
          {tab === "integrations" && isOwner ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <p
                  style={{
                    margin: 0,
                    fontSize: "13.5px",
                    color: "var(--text-secondary)",
                    flex: "1 1 280px",
                  }}
                >
                  Secrets are encrypted before storage and never shown in
                  plaintext again. Click{" "}
                  <span className="mono" style={{ color: "var(--text-primary)" }}>
                    ?
                  </span>{" "}
                  on any provider for where to get the key and your workspace
                  webhook URL.
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={testingIntegrations}
                  onClick={() => void handleTestIntegrations()}
                >
                  {testingIntegrations
                    ? "Testing connections…"
                    : "Test all connections"}
                </button>
              </div>

              {integrationChecks ? (
                <div
                  className="well"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "10px",
                  }}
                >
                  <div
                    style={{
                      fontSize: "12.5px",
                      fontWeight: 600,
                      color: "var(--text-primary)",
                    }}
                  >
                    Live connection test results
                  </div>
                  {integrationChecks.map((chk) => {
                    const dotColor =
                      chk.status === "ok"
                        ? "var(--ok)"
                        : chk.status === "warn"
                          ? "var(--warn)"
                          : chk.status === "error"
                            ? "var(--danger)"
                            : "var(--text-muted)";
                    const badgeLabel =
                      chk.status === "ok"
                        ? "Connected"
                        : chk.status === "warn"
                          ? "Attention"
                          : chk.status === "error"
                            ? "Error"
                            : "Not set";
                    return (
                      <div key={chk.id} className="gate-item">
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "8px",
                              fontSize: "13px",
                              fontWeight: 600,
                            }}
                          >
                            <span
                              className="status-dot"
                              style={{ background: dotColor }}
                              aria-hidden="true"
                            />
                            <span>{chk.label}</span>
                          </div>
                          <div
                            style={{
                              fontSize: "12px",
                              color: "var(--text-secondary)",
                              marginTop: "3px",
                            }}
                          >
                            {chk.summary}
                          </div>
                          {chk.detail ? (
                            <div
                              style={{
                                fontSize: "11.5px",
                                color: "var(--text-muted)",
                                marginTop: "2px",
                              }}
                            >
                              {chk.detail}
                            </div>
                          ) : null}
                        </div>
                        <span className="stage-badge">{badgeLabel}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {CREDENTIAL_META.map((item) => {
                const stored = credentials[item.kind];
                const inputVal = credInputs[item.kind] ?? "";
                const busy = credBusy === item.kind;
                const helpOpen = openHelp === item.kind;
                const origin =
                  typeof window !== "undefined" ? window.location.origin : "";
                const endpointUrl = item.buildEndpoint
                  ? item.buildEndpoint(origin, workspace.id)
                  : null;

                async function handleCopyEndpoint() {
                  if (!endpointUrl) return;
                  try {
                    await navigator.clipboard.writeText(endpointUrl);
                    setCopiedKind(item.kind);
                    onToast("Endpoint URL copied");
                    window.setTimeout(() => {
                      setCopiedKind((cur) =>
                        cur === item.kind ? null : cur,
                      );
                    }, 1800);
                  } catch {
                    onToast("Copy the URL manually from the box");
                  }
                }

                async function handleGenerateIngestSecret() {
                  const bytes = new Uint8Array(24);
                  crypto.getRandomValues(bytes);
                  const hex = Array.from(bytes, (b) =>
                    b.toString(16).padStart(2, "0"),
                  ).join("");
                  const generated = `outliaz_wh_${hex}`;
                  setCredInputs((prev) => ({
                    ...prev,
                    [item.kind]: generated,
                  }));
                  try {
                    await navigator.clipboard.writeText(generated);
                    onToast(
                      "Generated secret & copied to clipboard — click Save",
                    );
                  } catch {
                    onToast("Generated secret filled — click Save to store it");
                  }
                }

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
                    <div className="cred-card-head">
                      <div className="cred-card-identity">
                        <div
                          className={`cred-icon-tile${stored ? " is-configured" : ""}`}
                          aria-hidden="true"
                        >
                          {renderCredentialIcon(item.kind)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="cred-title-row">
                            <span className="cred-title">{item.label}</span>
                            <span className="cred-provider-pill">
                              {item.provider}
                            </span>
                            <span className="cred-help-wrap">
                              <button
                                type="button"
                                className="cred-help-btn"
                                aria-label={`Setup guide for ${item.label} (${item.provider})`}
                                aria-expanded={helpOpen}
                                aria-controls={`cred-help-${item.kind}`}
                                onClick={() =>
                                  setOpenHelp((cur) =>
                                    cur === item.kind ? null : item.kind,
                                  )
                                }
                              >
                                <svg
                                  width="12"
                                  height="12"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2.1"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                                  <path d="M12 17h.01" />
                                </svg>
                              </button>
                              <span className="cred-help-tip" role="tooltip">
                                Where to find this {item.provider} key
                              </span>
                            </span>
                          </div>
                          <div className="cred-desc">{item.description}</div>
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

                    {helpOpen ? (
                      <div
                        id={`cred-help-${item.kind}`}
                        className="cred-help-panel"
                        role="region"
                        aria-label={`${item.provider} ${item.label} setup guide`}
                      >
                        <div className="cred-help-header">
                          <span className="cred-help-kicker">
                            {item.provider} setup
                          </span>
                          <span className="cred-help-format">
                            {item.formatHint}
                          </span>
                        </div>

                        <ol className="cred-help-steps">
                          {item.steps.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ol>

                        {endpointUrl ? (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: "6px",
                            }}
                          >
                            <span className="field-sublabel" style={{ margin: 0 }}>
                              {item.endpointLabel}
                            </span>
                            <div className="cred-endpoint-box">
                              <span
                                className="cred-endpoint-url"
                                title={endpointUrl}
                              >
                                {endpointUrl}
                              </span>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                style={{ padding: "4px 10px", fontSize: "12px" }}
                                onClick={() => void handleCopyEndpoint()}
                              >
                                {copiedKind === item.kind ? "Copied" : "Copy"}
                              </button>
                            </div>
                          </div>
                        ) : null}

                        {item.eventChips && item.eventChips.length > 0 ? (
                          <div
                            style={{
                              display: "flex",
                              flexDirection: "column",
                              gap: "6px",
                            }}
                          >
                            <span className="field-sublabel" style={{ margin: 0 }}>
                              Events to enable
                            </span>
                            <div className="cred-chip-row">
                              {item.eventChips.map((evt) => (
                                <span key={evt} className="cred-event-chip">
                                  {evt}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : null}

                        <div className="cred-help-actions">
                          {item.dashboardUrl ? (
                            <a
                              href={item.dashboardUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="cred-external-link"
                            >
                              <span>{item.dashboardLabel}</span>
                              <svg
                                width="12"
                                height="12"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden="true"
                              >
                                <path d="M7 17 17 7" />
                                <path d="M7 7h10v10" />
                              </svg>
                            </a>
                          ) : item.canGenerate ? (
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              style={{ padding: "5px 11px", fontSize: "12px" }}
                              onClick={() => void handleGenerateIngestSecret()}
                            >
                              Generate secret
                            </button>
                          ) : (
                            <span />
                          )}
                          {item.note ? (
                            <span className="cred-hint-note">{item.note}</span>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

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
