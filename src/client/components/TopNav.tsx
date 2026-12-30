import { useEffect, useState, type ReactNode } from "react";
import type {
  SessionContext,
  WorkspaceMember,
  WorkspaceSummary,
} from "../api/client";
import {
  useAppearance,
  useGlideIndicator,
  usePresence,
} from "../lib/motion";
import { MotionToggleMenu, ThemeModeSwitch } from "./MotionControls";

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
  children?: ReactNode;
}

const TABS: Array<{ id: PrimaryTab; label: string }> = [
  { id: "prospects", label: "Prospects" },
  { id: "inbox", label: "Inbox" },
  { id: "sequences", label: "Sequences" },
  { id: "sourcing", label: "Sourcing" },
  { id: "reports", label: "Reports" },
];

const MOBILE_PRIMARY_TABS: PrimaryTab[] = ["prospects", "inbox", "sequences"];
const MOBILE_MORE_TABS: PrimaryTab[] = ["sourcing", "reports"];

function TabIcon({ tab }: { tab: PrimaryTab }) {
  switch (tab) {
    case "prospects":
      return (
        <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "inbox":
      return (
        <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
      );
    case "sequences":
      return (
        <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="6" cy="6" r="3" />
          <circle cx="18" cy="18" r="3" />
          <path d="M13 6h3a2 2 0 0 1 2 2v7" />
          <line x1="6" x2="6" y1="9" y2="21" />
        </svg>
      );
    case "sourcing":
      return (
        <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
          <path d="M11 8v6" />
          <path d="M8 11h6" />
        </svg>
      );
    case "reports":
      return (
        <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 3v18h18" />
          <path d="M18 17V9" />
          <path d="M13 17V5" />
          <path d="M8 17v-3" />
        </svg>
      );
  }
}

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
  children,
}: TopNavProps) {
  const { collapsed, toggleSidebar } = useAppearance();
  const { containerRef: navRef, rect: navRect } =
    useGlideIndicator<HTMLElement>(activeTab, [collapsed]);

  const [railTip, setRailTip] = useState<{
    label: string;
    top: number;
    left: number;
    visible: boolean;
  }>({ label: "", top: 0, left: 86, visible: false });

  const [moreOpen, setMoreOpen] = useState(false);
  const { mounted: moreMounted, phase: morePhase } = usePresence(moreOpen, 200);

  useEffect(() => {
    if (!collapsed) {
      setRailTip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
    }
  }, [collapsed]);

  useEffect(() => {
    if (!moreOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setMoreOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [moreOpen]);

  const activeMembers = members.filter((m) => m.status === "ACTIVE");
  const seatCount = Math.max(activeMembers.length, 1);
  const canToggleSending =
    session.role === "OWNER" || session.role === "ADMIN";
  const hasMultipleWorkspaces = session.memberships.length > 1;
  const activeTabLabel =
    TABS.find((t) => t.id === activeTab)?.label ?? "Prospects";
  const isMoreActive = MOBILE_MORE_TABS.includes(activeTab);

  function showRailTip(el: HTMLElement, label: string) {
    if (!collapsed) return;
    const rect = el.getBoundingClientRect();
    setRailTip({
      label,
      top: Math.round(rect.top + rect.height / 2),
      left: Math.round(rect.right + 10),
      visible: true,
    });
  }

  function hideRailTip() {
    setRailTip((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }

  return (
    <div className="o-shell">
      <aside className="o-sidebar" aria-label="Workspace sidebar">
        <button
          type="button"
          className="o-wordmark-btn"
          aria-label="Outliaz OS — Prospects"
          onClick={() => onSelectTab("prospects")}
        >
          <span className="o-wordmark-full">outliaz</span>
          <span className="o-wordmark-short" aria-hidden="true">
            o
          </span>
          <span className="o-wordmark-caption">Outliaz OS</span>
        </button>

        <nav ref={navRef} className="o-nav-group" aria-label="Main navigation">
          {navRect.visible ? (
            <span
              className="o-nav-pill"
              data-instant={navRect.instant ? "true" : "false"}
              style={{
                transform: `translateY(${navRect.y}px)`,
                height: `${navRect.height}px`,
              }}
              aria-hidden="true"
            />
          ) : null}

          {TABS.map((tab) => {
            const isActive = activeTab === tab.id;
            const badgeText =
              tab.id === "inbox" && unreadCount > 0 ? ` (${unreadCount})` : "";
            return (
              <button
                key={tab.id}
                type="button"
                id={`tab-${tab.id}`}
                data-nav={tab.id}
                data-glide-key={tab.id}
                className={`o-nav-link${isActive ? " active" : ""}`}
                aria-current={isActive ? "page" : undefined}
                onClick={() => onSelectTab(tab.id)}
                onMouseEnter={(e) =>
                  showRailTip(e.currentTarget, `${tab.label}${badgeText}`)
                }
                onMouseLeave={hideRailTip}
                onFocus={(e) =>
                  showRailTip(e.currentTarget, `${tab.label}${badgeText}`)
                }
                onBlur={hideRailTip}
              >
                <TabIcon tab={tab.id} />
                <span className="o-nav-label">{tab.label}</span>
                {tab.id === "inbox" && unreadCount > 0 ? (
                  <span className="tab-pill o-nav-badge tabular">
                    {unreadCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="o-sidebar-footer">
          <div className="o-identity">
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
              <div className="o-identity-name">{workspace.name}</div>
            )}
            <div className="o-identity-sub tabular">
              {session.name || session.email} · {seatCount}{" "}
              {seatCount === 1 ? "seat" : "seats"}
            </div>
          </div>

          <button
            type="button"
            id="settingsTrigger"
            className="o-nav-link"
            onClick={onOpenSettings}
            onMouseEnter={(e) => showRailTip(e.currentTarget, "Settings")}
            onMouseLeave={hideRailTip}
            onFocus={(e) => showRailTip(e.currentTarget, "Settings")}
            onBlur={hideRailTip}
            title="Workspace settings"
          >
            <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
            <span className="o-nav-label">Settings</span>
          </button>
        </div>
      </aside>

      <div
        className="o-rail-tip"
        data-visible={railTip.visible ? "true" : "false"}
        style={{ top: `${railTip.top}px`, left: `${railTip.left}px` }}
        role="tooltip"
        aria-hidden={!railTip.visible}
      >
        {railTip.label}
      </div>

      <div className="o-frame">
        <header className="topnav">
          <div className={`topnav-inner${wide ? " topnav-inner-wide" : ""}`}>
            <div className="topnav-left">
              <span className="o-tip-host o-desktop-only">
                <button
                  type="button"
                  id="sidebarToggleBtn"
                  className="icon-btn"
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  aria-expanded={!collapsed}
                  onClick={toggleSidebar}
                  style={{ width: "34px", padding: 0 }}
                >
                  {collapsed ? (
                    <svg
                      className="o-icon"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      style={{ width: "16px", height: "16px" }}
                    >
                      <rect width="18" height="18" x="3" y="3" rx="2" />
                      <path d="M9 3v18" />
                      <path d="m14 9 3 3-3 3" />
                    </svg>
                  ) : (
                    <svg
                      className="o-icon"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                      style={{ width: "16px", height: "16px" }}
                    >
                      <rect width="18" height="18" x="3" y="3" rx="2" />
                      <path d="M9 3v18" />
                      <path d="m16 15-3-3 3-3" />
                    </svg>
                  )}
                </button>
                <span className="o-tip" role="tooltip">
                  {collapsed ? "Expand sidebar" : "Collapse sidebar"}
                </span>
              </span>

              <span className="o-mobile-brand">outliaz</span>

              <div className="o-crumb">
                <span>outliaz</span>
                <span aria-hidden="true">/</span>
                <span className="o-crumb-current">{activeTabLabel}</span>
              </div>
            </div>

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
                  className={`status-dot${workspace.sendingEnabled ? " is-live" : ""}`}
                  style={{
                    background: workspace.sendingEnabled
                      ? "var(--ok)"
                      : "var(--warn)",
                  }}
                  aria-hidden="true"
                />
                <span className="delivery-pill-text">
                  {workspace.sendingEnabled
                    ? "Sending Active"
                    : "Sending Paused"}
                </span>
              </button>

              <button
                type="button"
                id="cmdTrigger"
                className="cmd-btn"
                onClick={onOpenCommandPalette}
                title="Quick jump command palette (⌘K)"
              >
                <svg
                  className="o-icon"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  style={{ width: "14px", height: "14px" }}
                >
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <span className="cmd-btn-label">Quick jump</span>
                <span className="kbd" aria-hidden="true">
                  ⌘K
                </span>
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

              <MotionToggleMenu />
              <ThemeModeSwitch />
            </div>
          </div>
        </header>

        {children}
      </div>

      <nav className="o-mobile-nav" aria-label="Mobile navigation">
        {MOBILE_PRIMARY_TABS.map((tabId) => {
          const tab = TABS.find((t) => t.id === tabId)!;
          const active = activeTab === tabId;
          return (
            <button
              key={tabId}
              type="button"
              className={`o-mobile-btn${active ? " active" : ""}`}
              aria-current={active ? "page" : undefined}
              onClick={() => {
                setMoreOpen(false);
                onSelectTab(tabId);
              }}
            >
              <TabIcon tab={tabId} />
              <span>
                {tab.label}
                {tabId === "inbox" && unreadCount > 0
                  ? ` (${unreadCount})`
                  : ""}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          className={`o-mobile-btn${isMoreActive || moreOpen ? " active" : ""}`}
          aria-expanded={moreOpen}
          aria-haspopup="dialog"
          onClick={() => setMoreOpen((prev) => !prev)}
        >
          <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="1" />
            <circle cx="19" cy="12" r="1" />
            <circle cx="5" cy="12" r="1" />
          </svg>
          <span>More</span>
        </button>
      </nav>

      {moreMounted ? (
        <div
          className="modal-backdrop o-sheet-wrap"
          data-state={morePhase}
          onClick={(e) => {
            if (e.target === e.currentTarget) setMoreOpen(false);
          }}
        >
          <div
            className="o-sheet-bottom"
            role="dialog"
            aria-modal="true"
            aria-label="More workspace views"
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: "12px",
              }}
            >
              <span
                style={{
                  fontSize: "14px",
                  fontWeight: 600,
                  color: "var(--text-primary)",
                }}
              >
                {workspace.name}
              </span>
              <button
                type="button"
                className="close-btn"
                aria-label="Close menu"
                onClick={() => setMoreOpen(false)}
              >
                ✕
              </button>
            </div>

            {hasMultipleWorkspaces ? (
              <div style={{ marginBottom: "12px" }}>
                <select
                  aria-label="Switch workspace (mobile)"
                  className="ws-select"
                  value={workspace.id}
                  onChange={(e) => {
                    onSwitchWorkspace(e.target.value);
                    setMoreOpen(false);
                  }}
                >
                  {session.memberships.map((m) => (
                    <option key={m.workspaceId} value={m.workspaceId}>
                      {m.workspaceName}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
              {MOBILE_MORE_TABS.map((tabId) => {
                const tab = TABS.find((t) => t.id === tabId)!;
                const active = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    className={`o-nav-link${active ? " active" : ""}`}
                    onClick={() => {
                      onSelectTab(tabId);
                      setMoreOpen(false);
                    }}
                  >
                    <TabIcon tab={tabId} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}

              <button
                type="button"
                className="o-nav-link"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenCommandPalette();
                }}
              >
                <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="11" cy="11" r="8" />
                  <path d="m21 21-4.3-4.3" />
                </svg>
                <span>Quick jump</span>
                <span className="kbd">⌘K</span>
              </button>

              <button
                type="button"
                className="o-nav-link"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenSettings();
                }}
              >
                <svg className="o-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
                <span>Settings</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
