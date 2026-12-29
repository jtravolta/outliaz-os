import type {
  SessionContext,
  WorkspaceMember,
  WorkspaceSummary,
} from "../api/client";

export type PrimaryTab =
  | "prospects"
  | "inbox"
  | "sequences"
  | "sourcing"
  | "reports";

export interface TopNavProps {
  activeTab: PrimaryTab;
  wide?: boolean;
  onSelectTab: (tab: PrimaryTab) => void;
  session: SessionContext;
  workspace: WorkspaceSummary;
  members: WorkspaceMember[];
  unreadCount: number;
  togglingSending: boolean;
  onToggleSending: () => void;
  onSwitchWorkspace: (workspaceId: string) => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

const TABS: Array<{ id: PrimaryTab; label: string }> = [
  { id: "prospects", label: "Prospects" },
  { id: "inbox", label: "Inbox" },
  { id: "sequences", label: "Sequences" },
  { id: "sourcing", label: "Sourcing" },
  { id: "reports", label: "Reports" },
];

function getInitials(name: string, email: string): string {
  const cleaned = name.trim();
  if (cleaned) {
    const parts = cleaned.split(/\s+/);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    return cleaned.slice(0, 1).toUpperCase();
  }
  return (email.trim()[0] ?? "U").toUpperCase();
}

export function TopNav({
  activeTab,
  wide = false,
  onSelectTab,
  session,
  workspace,
  members,
  unreadCount,
  togglingSending,
  onToggleSending,
  onSwitchWorkspace,
  onOpenCommandPalette,
  onOpenSettings,
}: TopNavProps) {
  const activeMembers = members.filter((m) => m.status === "ACTIVE");
  const seatCount = Math.max(activeMembers.length, 1);
  const canToggleSending =
    session.role === "OWNER" || session.role === "ADMIN";
  const hasMultipleWorkspaces = session.memberships.length > 1;

  return (
    <header className="topnav">
      <div className={`topnav-inner${wide ? " topnav-inner-wide" : ""}`}>
        <div className="brand">
          <span className="wordmark">
            <span className="wordmark-dot" aria-hidden="true" />
            outliaz
          </span>
          <span className="ws-divider" aria-hidden="true" />
          {hasMultipleWorkspaces ? (
            <select
              aria-label="Switch workspace"
              className="ws-select"
              value={workspace.id}
              onChange={(e) => onSwitchWorkspace(e.target.value)}
            >
              {session.memberships.map((m) => (
                <option key={m.workspaceId} value={m.workspaceId}>
                  {m.workspaceName}
                </option>
              ))}
            </select>
          ) : (
            <span className="ws-name tabular">
              {workspace.name} · {seatCount} {seatCount === 1 ? "seat" : "seats"}
            </span>
          )}
        </div>

        <nav className="nav-tabs" aria-label="Main navigation">
          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                id={`tab-${tab.id}`}
                data-nav={tab.id}
                className={`nav-tab${isActive ? " active" : ""}`}
                aria-current={isActive ? "page" : undefined}
                onClick={() => onSelectTab(tab.id)}
              >
                <span>{tab.label}</span>
                {tab.id === "inbox" && unreadCount > 0 ? (
                  <span className="tab-pill tabular">{unreadCount}</span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="topnav-right">
          <button
            type="button"
            id="deliveryToggle"
            className="delivery-pill"
            disabled={!canToggleSending || togglingSending}
            onClick={canToggleSending ? onToggleSending : undefined}
            title={
              canToggleSending
                ? "Toggle workspace email sending"
                : "Only workspace owners and admins can change sending status"
            }
          >
            <span
              className="status-dot"
              style={{
                background: workspace.sendingEnabled
                  ? "var(--ok)"
                  : "var(--warn)",
              }}
              aria-hidden="true"
            />
            <span className="delivery-pill-text">
              {workspace.sendingEnabled ? "Sending Active" : "Sending Paused"}
            </span>
          </button>

          <button
            type="button"
            id="cmdTrigger"
            className="cmd-btn"
            onClick={onOpenCommandPalette}
            title="Quick jump command palette (⌘K)"
          >
            <span>Quick jump</span>
            <span className="kbd" aria-hidden="true">⌘K</span>
          </button>

          {activeMembers.length > 0 ? (
            <div
              className="seat-stack"
              title={`Active team: ${activeMembers.map((m) => m.name || m.email).join(", ")}`}
            >
              {activeMembers.slice(0, 4).map((m) => (
                <span key={m.id} className="seat-avatar" aria-hidden="true">
                  {getInitials(m.name, m.email)}
                </span>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            id="settingsTrigger"
            className="icon-btn"
            onClick={onOpenSettings}
            title="Workspace settings"
          >
            Settings
          </button>
        </div>
      </div>
    </header>
  );
}
