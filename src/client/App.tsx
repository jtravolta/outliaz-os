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
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceSummary,
} from "./api/client";
import { CommandPalette } from "./components/CommandPalette";
import { SettingsModal } from "./components/SettingsModal";
import { TopNav, type PrimaryTab } from "./components/TopNav";
import {
  getMotionScale,
  isReducedMotionActive,
  useAppearance,
} from "./lib/motion";
import { InboxPage } from "./pages/InboxPage";
import { LoginPage } from "./pages/LoginPage";
import { ProspectsPage } from "./pages/ProspectsPage";
import { ReportsPage } from "./pages/ReportsPage";
import { SequencesPage } from "./pages/SequencesPage";
import { SourcingPage } from "./pages/SourcingPage";

interface ToastEntry {
  id: number;
  message: string;
  closing: boolean;
}

export function App() {
  const { replayTick } = useAppearance();

  const [authChecked, setAuthChecked] = useState(false);
  const [session, setSession] = useState<SessionContext | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitation[]>([]);
  const [taxonomy, setTaxonomy] = useState<TaxonomyResponse | null>(null);
  const [sequences, setSequences] = useState<SequenceSummary[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  const [activeTab, setActiveTab] = useState<PrimaryTab>("prospects");
  const [cmdOpen, setCmdOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [togglingSending, setTogglingSending] = useState(false);
  const [createModalSignal, setCreateModalSignal] = useState(0);

  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  const dismissToast = useCallback((id: number) => {
    const existing = toastTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }

    setToasts((prev) =>
      prev.map((item) => (item.id === id ? { ...item, closing: true } : item)),
    );

    const exitDelay = isReducedMotionActive()
      ? 0
      : Math.round(210 / getMotionScale());

    if (exitDelay <= 0) {
      setToasts((prev) => prev.filter((item) => item.id !== id));
      return;
    }

    const removeTimer = window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
      toastTimersRef.current.delete(id);
    }, exitDelay);
    toastTimersRef.current.set(id, removeTimer);
  }, []);

  const showToast = useCallback(
    (message: string) => {
      const id = ++toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-2), { id, message, closing: false }]);
      const autoTimer = window.setTimeout(() => {
        dismissToast(id);
      }, 3400);
      toastTimersRef.current.set(id, autoTimer);
    },
    [dismissToast],
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const refreshSequences = useCallback(async () => {
    try {
      const res = await sequencesApi.list();
      setSequences(res.sequences);
    } catch {
      // ignore transient error
    }
  }, []);

  const refreshUnread = useCallback(async () => {
    try {
      const res = await inboxApi.list("all");
      setUnreadCount(res.unreadThreadCount);
    } catch {
      // ignore transient error
    }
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
        setInvitations(wsRes.value.invitations);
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
    if (!session) return;
    void refreshUnread();
  }, [activeTab, session, refreshUnread]);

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
      setInvitations([]);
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
          <span className="wordmark-dot status-dot is-live" aria-hidden="true" />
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
        wide={activeTab === "inbox"}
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
      >
        <main
          key={`${activeTab}-${replayTick}`}
          className={
            activeTab === "inbox"
              ? "canvas canvas-wide o-page-enter"
              : "canvas o-page-enter"
          }
        >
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
          ) : activeTab === "inbox" ? (
            <InboxPage
              session={session}
              members={members}
              onUnreadCountChange={setUnreadCount}
              onToast={showToast}
            />
          ) : activeTab === "sequences" ? (
            <SequencesPage
              session={session}
              onSequencesChanged={() => void refreshSequences()}
              onToast={showToast}
            />
          ) : activeTab === "sourcing" ? (
            <SourcingPage
              workspaceId={workspace.id}
              onImportCompleted={() => void refreshUnread()}
              onToast={showToast}
            />
          ) : (
            <ReportsPage onToast={showToast} />
          )}
        </main>
      </TopNav>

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

      <SettingsModal
        open={settingsOpen}
        session={session}
        workspace={workspace}
        members={members}
        invitations={invitations}
        onClose={() => setSettingsOpen(false)}
        onWorkspaceUpdated={loadWorkspaceContext}
        onLogout={handleLogout}
        onToast={showToast}
      />

      {toasts.length > 0 ? (
        <div className="o-toast-stack" role="status" aria-live="polite">
          {toasts.map((item) => (
            <div
              key={item.id}
              className="toast"
              data-state={item.closing ? "closing" : "open"}
            >
              <span>{item.message}</span>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => dismissToast(item.id)}
                style={{
                  color: "var(--text-muted)",
                  padding: "2px 4px",
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                ✕
              </button>
              <span className="toast-bar" aria-hidden="true" />
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
