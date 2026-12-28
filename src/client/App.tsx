import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  authApi,
  inboxApi,
  sequencesApi,
  taxonomyApi,
  workspaceApi,
  type SequenceSummary,
  type SessionContext,
  type TaxonomyResponse,
  type WorkspaceMember,
  type WorkspaceSummary,
} from "./api/client";
import { CommandPalette } from "./components/CommandPalette";
import { TopNav, type PrimaryTab } from "./components/TopNav";
import { LoginPage } from "./pages/LoginPage";
import { ProspectsPage } from "./pages/ProspectsPage";

const TAB_PLACEHOLDER_COPY: Record<
  Exclude<PrimaryTab, "prospects">,
  { title: string; subtitle: string; body: string }
> = {
  inbox: {
    title: "Reply Inbox",
    subtitle:
      "Every prospect reply lands here in real time and automatically pauses active follow-ups.",
    body: "Inbound replies, thread assignment, and bounce alerts will appear here as soon as outreach conversations begin.",
  },
  sequences: {
    title: "Sequences & Offers",
    subtitle:
      "Build evidence-led multi-step outreach grounded in your agency's core service offers.",
    body: "Manage agency offers, multi-step follow-up cadences, and enrollment controls from this workspace view.",
  },
  sourcing: {
    title: "Sourcing & Imports",
    subtitle:
      "Bring in fresh lead lists with automatic duplicate protection and zero fake research.",
    body: "Upload CSV or JSON exports, connect external scrapers, or configure your inbound lead webhook here.",
  },
  reports: {
    title: "Reports & Analytics",
    subtitle:
      "Track pipeline conversion, reply performance, and team activity across your workspace.",
    body: "Funnel metrics, sending health, and reply rates will populate here as your team works through prospects.",
  },
};

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [session, setSession] = useState<SessionContext | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [taxonomy, setTaxonomy] = useState<TaxonomyResponse | null>(null);
  const [sequences, setSequences] = useState<SequenceSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [activeTab, setActiveTab] = useState<PrimaryTab>("prospects");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [togglingSending, setTogglingSending] = useState(false);
  const [createModalSignal, setCreateModalSignal] = useState(0);

  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 2800);
  }, []);

  const loadWorkspaceContext = useCallback(async () => {
    try {
      const me = await authApi.me();
      setSession(me.session);
      if (me.workspace) {
        setWorkspace(me.workspace);
      }

      const [wsRes, taxRes, seqRes, inboxRes] = await Promise.allSettled([
        workspaceApi.get(),
        taxonomyApi.get(),
        sequencesApi.list(),
        inboxApi.list("all"),
      ]);

      if (wsRes.status === "fulfilled") {
        setWorkspace(wsRes.value.workspace);
        setMembers(wsRes.value.members);
      }
      if (taxRes.status === "fulfilled") {
        setTaxonomy(taxRes.value);
      }
      if (seqRes.status === "fulfilled") {
        setSequences(seqRes.value.sequences);
      }
      if (inboxRes.status === "fulfilled") {
        setUnreadCount(inboxRes.value.unreadThreadCount);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        setWorkspace(null);
      }
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void loadWorkspaceContext();
  }, [loadWorkspaceContext]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function handleToggleSending() {
    if (!workspace) return;
    setTogglingSending(true);
    try {
      const next = !workspace.sendingEnabled;
      const res = await workspaceApi.update({ sendingEnabled: next });
      setWorkspace(res.workspace);
      showToast(
        next ? "Workspace sending resumed" : "Workspace sending paused",
      );
    } catch (err) {
      showToast(
        err instanceof ApiError
          ? err.message
          : "Unable to update sending status",
      );
    } finally {
      setTogglingSending(false);
    }
  }

  async function handleSwitchWorkspace(workspaceId: string) {
    try {
      await authApi.switchWorkspace(workspaceId);
      await loadWorkspaceContext();
      showToast("Switched workspace");
    } catch (err) {
      showToast(
        err instanceof ApiError ? err.message : "Unable to switch workspace",
      );
    }
  }

  async function handleLogout() {
    try {
      await authApi.logout();
    } finally {
      setSettingsOpen(false);
      setSession(null);
      setWorkspace(null);
      setMembers([]);
    }
  }

  if (!authChecked) {
    return (
      <main className="login-shell">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "10px",
            color: "var(--text-secondary)",
            fontSize: "14px",
          }}
        >
          <span className="wordmark-dot" aria-hidden="true" />
          Loading workspace…
        </div>
      </main>
    );
  }

  if (!session || !workspace) {
    return <LoginPage onAuthenticated={loadWorkspaceContext} />;
  }

  const canToggleSending =
    session.role === "OWNER" || session.role === "ADMIN";

  return (
    <>
      <TopNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        session={session}
        workspace={workspace}
        members={members}
        unreadCount={unreadCount}
        togglingSending={togglingSending}
        onToggleSending={handleToggleSending}
        onSwitchWorkspace={handleSwitchWorkspace}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="canvas">
        {activeTab === "prospects" ? (
          <ProspectsPage
            session={session}
            members={members}
            taxonomy={taxonomy}
            sequences={sequences}
            unreadCount={unreadCount}
            createModalSignal={createModalSignal}
            onNavigateSourcing={() => setActiveTab("sourcing")}
            onToast={showToast}
          />
        ) : (
          <section
            id={`view-${activeTab}`}
            style={{ display: "flex", flexDirection: "column", gap: "28px" }}
          >
            <div className="page-head">
              <div>
                <h1>{TAB_PLACEHOLDER_COPY[activeTab].title}</h1>
                <p>{TAB_PLACEHOLDER_COPY[activeTab].subtitle}</p>
              </div>
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setActiveTab("prospects")}
                >
                  Back to Prospects
                </button>
              </div>
            </div>

            <div className="surface-card panel-pad">
              <p
                style={{
                  margin: 0,
                  color: "var(--text-secondary)",
                  maxWidth: "600px",
                }}
              >
                {TAB_PLACEHOLDER_COPY[activeTab].body}
              </p>
            </div>
          </section>
        )}
      </main>

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        onSelectTab={setActiveTab}
        onNewProspect={() => setCreateModalSignal((n) => n + 1)}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSending={handleToggleSending}
        sendingEnabled={workspace.sendingEnabled}
        unreadCount={unreadCount}
        canToggleSending={canToggleSending}
      />

      {settingsOpen ? (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSettingsOpen(false);
          }}
        >
          <div
            className="detail-modal"
            style={{ maxWidth: "560px" }}
            role="dialog"
            aria-modal="true"
            aria-label="Workspace settings"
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
                  Workspace settings
                </h2>
                <div
                  style={{
                    fontSize: "13px",
                    color: "var(--text-muted)",
                    marginTop: "4px",
                  }}
                >
                  Signed in as {session.email}
                </div>
              </div>
              <button
                type="button"
                className="close-btn"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
              >
                ✕
              </button>
            </div>

            <div
              style={{
                padding: "24px 36px",
                display: "flex",
                flexDirection: "column",
                gap: "16px",
              }}
            >
              <div className="well">
                <div className="gate-item">
                  <span>Workspace</span>
                  <strong>{workspace.name}</strong>
                </div>
                <div className="gate-item">
                  <span>Email sending</span>
                  <span
                    style={{
                      color: workspace.sendingEnabled
                        ? "var(--ok)"
                        : "var(--warn)",
                    }}
                  >
                    {workspace.sendingEnabled ? "Active" : "Paused"}
                  </span>
                </div>
                <div className="gate-item">
                  <span>Daily send limit</span>
                  <span className="tabular">{workspace.dailySendCap} / day</span>
                </div>
              </div>
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={handleLogout}
              >
                Sign out
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setSettingsOpen(false)}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toastMsg ? (
        <div className="toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      ) : null}
    </>
  );
}
