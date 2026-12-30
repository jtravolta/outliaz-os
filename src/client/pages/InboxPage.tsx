import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { humanLabel } from "../../shared/taxonomy";
import {
  ApiError,
  inboxApi,
  mailboxesApi,
  type InboxMessage,
  type InboxProspectSummary,
  type InboxThread,
  type MailboxRecord,
  type SessionContext,
  type WorkspaceDomainRecord,
  type WorkspaceMember,
} from "../api/client";
import { ComposeEmailModal } from "../components/ComposeEmailModal";
import { ManageAddressesModal } from "../components/ManageAddressesModal";

export type InboxFilter = "all" | "unread" | "mine" | "bounces";
type RailSelection =
  | { kind: "scope"; scope: "all" | "mine" | "shared" }
  | { kind: "mailbox"; mailboxId: string };

export interface InboxPageProps {
  session: SessionContext;
  members: WorkspaceMember[];
  onUnreadCountChange: (count: number) => void;
  onToast: (message: string) => void;
}

const FILTER_OPTIONS: Array<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "mine", label: "Assigned to me" },
  { id: "bounces", label: "Bounces" },
];

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function getThreadStatusInfo(status: InboxThread["status"]): {
  label: string;
  dot: string;
} {
  if (status === "BOUNCED") return { label: "Bounced", dot: "var(--danger)" };
  if (status === "OPEN") return { label: "Needs reply", dot: "var(--accent)" };
  if (status === "WAITING") return { label: "Waiting", dot: "var(--info)" };
  return { label: "Closed", dot: "var(--text-muted)" };
}

function serializeSelection(sel: RailSelection): string {
  return sel.kind === "scope" ? `scope:${sel.scope}` : `mb:${sel.mailboxId}`;
}

function parseSelection(raw: string): RailSelection {
  if (raw.startsWith("mb:")) {
    return { kind: "mailbox", mailboxId: raw.slice(3) };
  }
  const scope = raw.slice("scope:".length);
  if (scope === "mine" || scope === "shared") {
    return { kind: "scope", scope };
  }
  return { kind: "scope", scope: "all" };
}

function LockIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function InboxIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </svg>
  );
}

function UserIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  );
}

function UsersIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

function RefreshIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

export function InboxPage({
  session,
  members,
  onUnreadCountChange,
  onToast,
}: InboxPageProps) {
  const [selection, setSelection] = useState<RailSelection>({
    kind: "scope",
    scope: "all",
  });
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [loading, setLoading] = useState(true);

  const [mailboxes, setMailboxes] = useState<MailboxRecord[]>([]);
  const [domains, setDomains] = useState<WorkspaceDomainRecord[]>([]);
  const [teamRailExpanded, setTeamRailExpanded] = useState(true);
  const [manageOpen, setManageOpen] = useState(false);
  const [manageInitialTab, setManageInitialTab] = useState<"mine" | "team">(
    "mine",
  );
  const [composeOpen, setComposeOpen] = useState(false);

  const isAdmin = session.role === "OWNER" || session.role === "ADMIN";
  const openManage = (tab: "mine" | "team" = "mine") => {
    setManageInitialTab(tab);
    setManageOpen(true);
  };

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [detailThread, setDetailThread] = useState<InboxThread | null>(null);
  const [detailMessages, setDetailMessages] = useState<InboxMessage[]>([]);
  const [detailProspect, setDetailProspect] =
    useState<InboxProspectSummary | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [replyFromByThread, setReplyFromByThread] = useState<
    Record<string, string>
  >({});
  const [includeSignature, setIncludeSignature] = useState(true);
  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);

  const detailReqRef = useRef(0);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === "ACTIVE"),
    [members],
  );

  const myAddresses = useMemo(
    () =>
      mailboxes.filter(
        (m) => m.ownership === "PERSONAL" && m.ownerUserId === session.userId,
      ),
    [mailboxes, session.userId],
  );

  const sharedAddresses = useMemo(
    () => mailboxes.filter((m) => m.ownership === "SHARED"),
    [mailboxes],
  );

  const teamAddresses = useMemo(
    () =>
      mailboxes.filter(
        (m) => m.ownership === "PERSONAL" && m.ownerUserId !== session.userId,
      ),
    [mailboxes, session.userId],
  );

  const sendableMailboxes = useMemo(
    () => mailboxes.filter((m) => m.canSend),
    [mailboxes],
  );

  const defaultSendableMailbox = useMemo(() => {
    return (
      sendableMailboxes.find(
        (m) =>
          m.ownership === "PERSONAL" &&
          m.isDefault &&
          m.status === "ACTIVE" &&
          m.sentToday < m.dailySendCap,
      ) ??
      sendableMailboxes.find(
        (m) => m.status === "ACTIVE" && m.sentToday < m.dailySendCap,
      ) ??
      sendableMailboxes[0] ??
      null
    );
  }, [sendableMailboxes]);

  const loadMailboxes = useCallback(async () => {
    try {
      const res = await mailboxesApi.list();
      setMailboxes(res.mailboxes);
      setDomains(res.domains);
    } catch {
      // Keep UI functional even if mailboxes endpoint is temporarily unreachable
    }
  }, []);

  const loadThreads = useCallback(
    async (activeSelection: RailSelection, activeFilter: InboxFilter) => {
      setLoading(true);
      try {
        const res = await inboxApi.list({
          filter: activeFilter,
          scope:
            activeSelection.kind === "scope" ? activeSelection.scope : "all",
          mailboxId:
            activeSelection.kind === "mailbox"
              ? activeSelection.mailboxId
              : null,
        });
        setThreads(res.threads);
        onUnreadCountChange(res.unreadThreadCount);
        setSelectedThreadId((prev) => {
          if (prev && res.threads.some((t) => t.id === prev)) return prev;
          return res.threads[0]?.id ?? null;
        });
      } catch {
        onToast("Unable to load inbox conversations.");
      } finally {
        setLoading(false);
      }
    },
    [onToast, onUnreadCountChange],
  );

  useEffect(() => {
    void loadMailboxes();
  }, [loadMailboxes]);

  useEffect(() => {
    void loadThreads(selection, filter);
  }, [selection, filter, loadThreads]);

  const loadThreadDetail = useCallback(
    async (threadId: string, markRead = true) => {
      const reqId = ++detailReqRef.current;
      setDetailLoading(true);
      setReplyError(null);
      try {
        const res = await inboxApi.get(threadId, { markRead });
        if (detailReqRef.current !== reqId) return;
        setDetailThread(res.thread);
        setDetailMessages(res.messages);
        setDetailProspect(res.prospect);
        if (markRead) {
          setThreads((prev) =>
            prev.map((t) =>
              t.id === threadId ? { ...t, unread: false, unreadCount: 0 } : t,
            ),
          );
          const refreshed = await inboxApi.list("all").catch(() => null);
          if (refreshed) {
            onUnreadCountChange(refreshed.unreadThreadCount);
          }
          void loadMailboxes();
        }
      } catch {
        if (detailReqRef.current === reqId) {
          onToast("Could not load conversation messages.");
        }
      } finally {
        if (detailReqRef.current === reqId) {
          setDetailLoading(false);
        }
      }
    },
    [loadMailboxes, onToast, onUnreadCountChange],
  );

  useEffect(() => {
    if (!selectedThreadId) {
      setDetailThread(null);
      setDetailMessages([]);
      setDetailProspect(null);
      return;
    }
    void loadThreadDetail(selectedThreadId, true);
  }, [selectedThreadId, loadThreadDetail]);

  const resolvedReplyMailbox = useMemo(() => {
    if (!detailThread) return defaultSendableMailbox;
    const explicitId = replyFromByThread[detailThread.id];
    if (explicitId) {
      const found = sendableMailboxes.find((m) => m.id === explicitId);
      if (found) return found;
    }
    if (detailThread.mailboxId) {
      const threadMb = sendableMailboxes.find(
        (m) =>
          m.id === detailThread.mailboxId &&
          m.status === "ACTIVE" &&
          m.sentToday < m.dailySendCap,
      );
      if (threadMb) return threadMb;
    }
    return defaultSendableMailbox;
  }, [detailThread, replyFromByThread, sendableMailboxes, defaultSendableMailbox]);

  async function handleAssignChange(nextUserId: string) {
    if (!detailThread) return;
    setAssigning(true);
    try {
      const res = await inboxApi.assign(detailThread.id, nextUserId || null);
      setDetailThread(res.thread);
      setThreads((prev) =>
        prev.map((t) =>
          t.id === res.thread.id
            ? {
                ...t,
                assignedUserId: res.thread.assignedUserId,
                assignedUserName: res.thread.assignedUserName,
              }
            : t,
        ),
      );
      onToast(
        res.thread.assignedUserName
          ? `Assigned thread to ${res.thread.assignedUserName}`
          : "Thread unassigned",
      );
    } catch (err) {
      onToast(
        err instanceof ApiError ? err.message : "Could not reassign thread.",
      );
    } finally {
      setAssigning(false);
    }
  }

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!detailThread || !replyText.trim()) return;
    setSendingReply(true);
    setReplyError(null);
    try {
      const res = await inboxApi.reply(detailThread.id, replyText.trim(), {
        mailboxId: resolvedReplyMailbox?.id,
        includeSignature,
      });
      setDetailMessages((prev) => [...prev, res.message]);
      setDetailThread((prev) =>
        prev ? { ...prev, ...res.thread } : res.thread,
      );
      setReplyText("");
      onToast(
        resolvedReplyMailbox
          ? `Reply sent from ${resolvedReplyMailbox.email}`
          : "Reply sent",
      );
      void Promise.all([loadThreads(selection, filter), loadMailboxes()]);
    } catch (err) {
      setReplyError(
        err instanceof ApiError ? err.message : "Unable to send reply.",
      );
    } finally {
      setSendingReply(false);
    }
  }

  const allUnread = useMemo(
    () => mailboxes.reduce((sum, m) => sum + (m.unreadThreadCount ?? 0), 0),
    [mailboxes],
  );
  const mineUnread = useMemo(
    () => myAddresses.reduce((sum, m) => sum + (m.unreadThreadCount ?? 0), 0),
    [myAddresses],
  );
  const sharedUnread = useMemo(
    () =>
      sharedAddresses.reduce((sum, m) => sum + (m.unreadThreadCount ?? 0), 0),
    [sharedAddresses],
  );

  const scopeTitle = useMemo(() => {
    if (selection.kind === "scope") {
      if (selection.scope === "mine") return "My Addresses";
      if (selection.scope === "shared") return "Shared Mailboxes";
      return "All Inboxes";
    }
    return (
      mailboxes.find((m) => m.id === selection.mailboxId)?.email ?? "Mailbox"
    );
  }, [selection, mailboxes]);

  const threadMailboxRecord = detailThread?.mailboxId
    ? mailboxes.find((m) => m.id === detailThread.mailboxId) ?? null
    : null;

  function renderMailboxRailButton(mb: MailboxRecord) {
    const isActive =
      selection.kind === "mailbox" && selection.mailboxId === mb.id;
    const unread = mb.unreadThreadCount ?? 0;
    const remaining = Math.max(0, mb.dailySendCap - mb.sentToday);
    const pct = Math.min(
      100,
      Math.round((mb.sentToday / Math.max(1, mb.dailySendCap)) * 100),
    );
    const dotColor =
      mb.status === "PAUSED"
        ? "var(--text-muted)"
        : remaining === 0
          ? "var(--danger)"
          : pct >= 80
            ? "var(--warn)"
            : "var(--ok)";
    const fillClass =
      mb.status === "PAUSED"
        ? " paused"
        : remaining === 0
          ? " full"
          : pct >= 80
            ? " warn"
            : "";

    return (
      <button
        key={mb.id}
        type="button"
        className={`rail-item${isActive ? " active" : ""}`}
        onClick={() => setSelection({ kind: "mailbox", mailboxId: mb.id })}
      >
        <div className="rail-row">
          <div className="rail-row-left">
            <span
              className="status-dot"
              style={{ background: dotColor }}
              aria-hidden="true"
            />
            <span className="rail-email" title={mb.email}>
              {mb.email}
            </span>
            {mb.visibility === "PRIVATE" ? (
              <span
                style={{ color: "var(--warn)", display: "inline-flex" }}
                title="Private mailbox"
              >
                <LockIcon />
              </span>
            ) : null}
          </div>
          {unread > 0 ? (
            <span className="rail-count accent tabular">{unread}</span>
          ) : null}
        </div>
        <div className="rail-meta">
          <div className="cap-track">
            <div className={`cap-fill${fillClass}`} style={{ width: `${pct}%` }} />
          </div>
          <span className="cap-text tabular">
            {mb.status === "PAUSED"
              ? "Paused"
              : mb.isDefault &&
                  mb.ownership === "PERSONAL" &&
                  mb.ownerUserId === session.userId
                ? `Default · ${mb.sentToday}/${mb.dailySendCap}`
                : `${mb.sentToday}/${mb.dailySendCap}`}
          </span>
        </div>
      </button>
    );
  }

  return (
    <section
      id="view-inbox"
      style={{ display: "flex", flexDirection: "column", gap: "22px" }}
    >
      <div className="page-head">
        <div>
          <h1>Reply Inbox</h1>
          <p>
            Manage multiple verified Resend addresses per team member alongside
            shared agency inboxes.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary inbox-refresh-btn"
            aria-label="Refresh inbox"
            title="Refresh inbox"
            onClick={() => {
              void loadThreads(selection, filter);
              void loadMailboxes();
            }}
          >
            <RefreshIcon />
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => openManage("mine")}
          >
            <MailIcon />
            Manage addresses
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={sendableMailboxes.length === 0}
            onClick={() => setComposeOpen(true)}
          >
            <PlusIcon />
            Compose
          </button>
        </div>
      </div>

      {/* Compact Mailbox Selector for tablet/mobile (< 1160px) */}
      <div className="inbox-mobile-mailbox-bar">
        <label
          htmlFor="inbox-mobile-mailbox-select"
          className="mono"
          style={{ fontSize: "11.5px", color: "var(--text-muted)" }}
        >
          MAILBOX
        </label>
        <select
          id="inbox-mobile-mailbox-select"
          className="select select-sm"
          style={{ maxWidth: "340px" }}
          value={serializeSelection(selection)}
          onChange={(e) => setSelection(parseSelection(e.target.value))}
        >
          <option value="scope:all">All Inboxes ({allUnread} unread)</option>
          <option value="scope:mine">My Addresses ({mineUnread} unread)</option>
          <option value="scope:shared">
            Shared Mailboxes ({sharedUnread} unread)
          </option>
          {myAddresses.length > 0 ? (
            <optgroup label="My Addresses">
              {myAddresses.map((m) => (
                <option key={m.id} value={`mb:${m.id}`}>
                  {m.email}
                  {m.visibility === "PRIVATE" ? " (Private)" : ""}
                </option>
              ))}
            </optgroup>
          ) : null}
          {sharedAddresses.length > 0 ? (
            <optgroup label="Shared">
              {sharedAddresses.map((m) => (
                <option key={m.id} value={`mb:${m.id}`}>
                  {m.email}
                </option>
              ))}
            </optgroup>
          ) : null}
          {teamAddresses.length > 0 ? (
            <optgroup label="Team">
              {teamAddresses.map((m) => (
                <option key={m.id} value={`mb:${m.id}`}>
                  {m.email}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </div>

      <div className="inbox-grid">
        {/* Column 1: Mailbox Rail */}
        <aside
          className="surface-card mailbox-rail-wrap"
          aria-label="Mailbox filters"
        >
          <div className="mailbox-rail">
            <div className="rail-section">
              <button
                type="button"
                className={`rail-item${selection.kind === "scope" && selection.scope === "all" ? " active" : ""}`}
                onClick={() => setSelection({ kind: "scope", scope: "all" })}
              >
                <div className="rail-row">
                  <div className="rail-row-left">
                    <InboxIcon />
                    <span className="rail-name">All Inboxes</span>
                  </div>
                  {allUnread > 0 ? (
                    <span className="rail-count accent tabular">
                      {allUnread}
                    </span>
                  ) : null}
                </div>
              </button>
              <button
                type="button"
                className={`rail-item${selection.kind === "scope" && selection.scope === "mine" ? " active" : ""}`}
                onClick={() => setSelection({ kind: "scope", scope: "mine" })}
              >
                <div className="rail-row">
                  <div className="rail-row-left">
                    <UserIcon />
                    <span className="rail-name">My Addresses</span>
                  </div>
                  {mineUnread > 0 ? (
                    <span className="rail-count tabular">{mineUnread}</span>
                  ) : null}
                </div>
              </button>
              <button
                type="button"
                className={`rail-item${selection.kind === "scope" && selection.scope === "shared" ? " active" : ""}`}
                onClick={() => setSelection({ kind: "scope", scope: "shared" })}
              >
                <div className="rail-row">
                  <div className="rail-row-left">
                    <UsersIcon />
                    <span className="rail-name">Shared Mailboxes</span>
                  </div>
                  {sharedUnread > 0 ? (
                    <span className="rail-count tabular">{sharedUnread}</span>
                  ) : null}
                </div>
              </button>
            </div>

            <div className="rail-divider" />

            <div className="rail-section">
              <div className="rail-label">
                <span>My Addresses ({myAddresses.length})</span>
              </div>
              {myAddresses.length > 0 ? (
                myAddresses.map(renderMailboxRailButton)
              ) : (
                <div
                  style={{
                    padding: "6px 10px",
                    fontSize: "12px",
                    color: "var(--text-muted)",
                  }}
                >
                  No personal addresses yet
                </div>
              )}
            </div>

            <div className="rail-divider" />
            <div className="rail-section">
              <div className="rail-label">
                <span>Shared ({sharedAddresses.length})</span>
              </div>
              {sharedAddresses.length > 0 ? (
                sharedAddresses.map(renderMailboxRailButton)
              ) : isAdmin ? (
                <button
                  type="button"
                  className="rail-empty-btn"
                  onClick={() => openManage("team")}
                >
                  + Add shared mailbox
                </button>
              ) : (
                <div
                  style={{
                    padding: "6px 10px",
                    fontSize: "12px",
                    color: "var(--text-muted)",
                  }}
                >
                  No shared mailboxes yet
                </div>
              )}
            </div>

            {teamAddresses.length > 0 ? (
              <>
                <div className="rail-divider" />
                <div className="rail-section">
                  <button
                    type="button"
                    className="rail-label"
                    aria-expanded={teamRailExpanded}
                    onClick={() => setTeamRailExpanded((v) => !v)}
                  >
                    <span>Team Addresses ({teamAddresses.length})</span>
                    <span>{teamRailExpanded ? "−" : "+"}</span>
                  </button>
                  {teamRailExpanded
                    ? teamAddresses.map(renderMailboxRailButton)
                    : null}
                </div>
              </>
            ) : null}

            <div className="rail-divider" />

            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ width: "100%" }}
              onClick={() => openManage("mine")}
            >
              + Manage addresses
            </button>
          </div>
        </aside>

        {/* Column 2: Thread List */}
        <div className="surface-card" id="inboxList">
          <div className="thread-pane-head">
            <div className="thread-scope-row">
              <span className="thread-scope-title">{scopeTitle}</span>
              <span
                className="mono"
                style={{ fontSize: "11px", color: "var(--text-muted)" }}
              >
                {threads.length} {threads.length === 1 ? "thread" : "threads"}
              </span>
            </div>
            <div
              className="stage-strip"
              role="group"
              aria-label="Filter inbox conversations"
            >
              {FILTER_OPTIONS.map((opt) => {
                const active = filter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`stage-pill${active ? " active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setFilter(opt.id)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {loading && threads.length === 0 ? (
            <div className="empty-state">
              <p>Loading conversations…</p>
            </div>
          ) : threads.length === 0 ? (
            <div className="empty-state">
              <h2>No conversations yet</h2>
              <p>
                Prospect replies and delivery notices will appear here as soon
                as outreach conversations begin.
              </p>
            </div>
          ) : (
            <div>
              {threads.map((thread) => {
                const isSelected = thread.id === selectedThreadId;
                const statusInfo = getThreadStatusInfo(thread.status);
                const title =
                  thread.prospect?.businessName ||
                  thread.contactEmail ||
                  "Prospect conversation";

                return (
                  <button
                    key={thread.id}
                    type="button"
                    className={`thread-item${isSelected ? " active" : ""}`}
                    onClick={() => setSelectedThreadId(thread.id)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        width: "100%",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                          minWidth: 0,
                        }}
                      >
                        <span
                          className="status-dot"
                          style={{ background: statusInfo.dot }}
                          aria-hidden="true"
                        />
                        <span
                          style={{
                            fontSize: "14.5px",
                            fontWeight: thread.unread ? 700 : 600,
                            color: "var(--text-primary)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {title}
                        </span>
                      </div>
                      <span
                        className="tabular"
                        style={{
                          fontSize: "12px",
                          color: "var(--text-muted)",
                          flexShrink: 0,
                        }}
                      >
                        {formatRelativeTime(
                          thread.lastMessageAt ?? thread.createdAt,
                        )}
                      </span>
                    </div>

                    <div
                      style={{
                        fontSize: "13px",
                        color: "var(--text-secondary)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {thread.subject}
                    </div>

                    {thread.lastMessagePreview ? (
                      <div
                        style={{
                          fontSize: "12.5px",
                          color: "var(--text-muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {thread.lastMessagePreview}
                      </div>
                    ) : null}

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        marginTop: "4px",
                      }}
                    >
                      {selection.kind === "scope" && thread.mailbox ? (
                        <span className="thread-mailbox-chip">
                          {thread.mailbox.visibility === "PRIVATE" ? (
                            <LockIcon />
                          ) : null}
                          <span>{thread.mailbox.email}</span>
                        </span>
                      ) : (
                        <span
                          style={{ fontSize: "12px", color: "var(--text-muted)" }}
                        >
                          {thread.assignedUserName || "Unassigned"}
                        </span>
                      )}
                      <span
                        style={{
                          fontSize: "11.5px",
                          color: statusInfo.dot,
                          fontWeight: 500,
                          flexShrink: 0,
                        }}
                      >
                        {statusInfo.label}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Column 3: Conversation Detail */}
        <div className="surface-card detail-pane" id="inboxDetail">
          {!selectedThreadId ? (
            <div className="empty-state">
              <h2>Select a conversation</h2>
              <p>
                Choose a thread on the left to review message history, pick
                which address to reply from, or reassign a team seat.
              </p>
            </div>
          ) : detailLoading && !detailThread ? (
            <div className="empty-state">
              <p>Loading conversation…</p>
            </div>
          ) : detailThread ? (
            <>
              {/* Thread Header */}
              <div className="detail-header">
                <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                    }}
                  >
                    <h2
                      style={{
                        margin: 0,
                        fontSize: "20px",
                        fontWeight: 600,
                        letterSpacing: "-0.02em",
                      }}
                    >
                      {detailProspect?.businessName ||
                        detailThread.contactEmail ||
                        "Conversation"}
                    </h2>
                    {detailProspect ? (
                      <span className="stage-badge">
                        {humanLabel("stage", detailProspect.stage)}
                      </span>
                    ) : null}
                    <span
                      className="stage-badge"
                      style={{
                        borderColor: "rgba(52, 211, 153, 0.32)",
                        color: "var(--ok)",
                      }}
                    >
                      <span
                        className="status-dot"
                        style={{ background: "var(--ok)" }}
                        aria-hidden="true"
                      />
                      Follow-ups auto-paused
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: "13.5px",
                      color: "var(--text-secondary)",
                      marginTop: "6px",
                    }}
                  >
                    {detailThread.subject}
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      flexWrap: "wrap",
                      fontSize: "12px",
                      color: "var(--text-muted)",
                      marginTop: "8px",
                    }}
                  >
                    <span>
                      {detailProspect?.contactName ? (
                        <>
                          {detailProspect.contactName}
                          {" · "}
                        </>
                      ) : null}
                      <span className="mono">
                        {detailProspect?.contactEmail ||
                          detailThread.contactEmail}
                      </span>
                    </span>
                    {detailThread.mailbox ? (
                      <span
                        className={`mini-tag${detailThread.mailbox.visibility === "PRIVATE" ? " private" : detailThread.mailbox.ownership === "SHARED" ? " shared" : ""}`}
                      >
                        {detailThread.mailbox.visibility === "PRIVATE" ? (
                          <LockIcon />
                        ) : null}
                        {detailThread.mailbox.email}
                        {detailThread.mailbox.ownership === "SHARED"
                          ? " · Shared"
                          : detailThread.mailbox.visibility === "PRIVATE"
                            ? " · Private"
                            : ""}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    flexShrink: 0,
                  }}
                >
                  <label
                    htmlFor="inbox-seat-select"
                    style={{ fontSize: "12px", color: "var(--text-muted)" }}
                  >
                    Assigned seat
                  </label>
                  <select
                    id="inbox-seat-select"
                    className="select select-sm"
                    style={{ width: "auto" }}
                    value={detailThread.assignedUserId ?? ""}
                    disabled={assigning}
                    onChange={(e) => void handleAssignChange(e.target.value)}
                  >
                    <option value="">Unassigned</option>
                    {activeMembers.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name || m.email}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Message History */}
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: "14px",
                }}
              >
                {detailMessages.length === 0 ? (
                  <div
                    className="well"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {detailThread.lastMessagePreview ||
                      "No messages recorded on this thread yet."}
                  </div>
                ) : (
                  detailMessages.map((msg) => {
                    const isOutbound = msg.direction === "OUTBOUND";
                    const isBounced = msg.status === "BOUNCED";
                    return (
                      <article
                        key={msg.id}
                        className={`msg-bubble${isOutbound ? " outbound" : ""}${isBounced ? " bounced" : ""}`}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "8px",
                            fontSize: "12px",
                            flexWrap: "wrap",
                          }}
                        >
                          <div style={{ color: "var(--text-secondary)" }}>
                            <strong
                              className="mono"
                              style={{
                                color: "var(--text-primary)",
                                fontSize: "11.5px",
                              }}
                            >
                              {msg.fromEmail}
                            </strong>{" "}
                            <span style={{ color: "var(--text-muted)" }}>→ </span>
                            <span
                              className="mono"
                              style={{ fontSize: "11.5px" }}
                            >
                              {msg.toEmail}
                            </span>
                          </div>
                          <span
                            className="tabular"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {formatRelativeTime(
                              msg.receivedAt ?? msg.sentAt ?? msg.createdAt,
                            )}
                          </span>
                        </div>
                        <div
                          style={{
                            whiteSpace: "pre-wrap",
                            fontSize: "13.5px",
                            lineHeight: 1.65,
                            color: "var(--text-primary)",
                          }}
                        >
                          {msg.bodyText || msg.errorMessage || "(Empty message)"}
                        </div>
                      </article>
                    );
                  })
                )}
              </div>

              {/* Reply Composer */}
              {detailThread.status === "BOUNCED" ? (
                <div className="inline-alert" role="status">
                  This contact bounced. Active follow-ups were paused
                  automatically so no further emails are sent to this address.
                </div>
              ) : (
                <form
                  onSubmit={(e) => void handleSendReply(e)}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                    paddingTop: "18px",
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  {threadMailboxRecord && !threadMailboxRecord.canSend ? (
                    <div className="inbox-notice info">
                      This thread belongs to{" "}
                      <strong className="mono">{threadMailboxRecord.email}</strong>{" "}
                      ({threadMailboxRecord.ownerName || "teammate"}&apos;s
                      personal address). Your reply will send from your selected
                      address below.
                    </div>
                  ) : threadMailboxRecord &&
                    threadMailboxRecord.status === "PAUSED" ? (
                    <div className="inbox-notice warn">
                      <strong className="mono">{threadMailboxRecord.email}</strong>{" "}
                      is paused. Select another active address below or resume it
                      in Manage addresses.
                    </div>
                  ) : threadMailboxRecord &&
                    threadMailboxRecord.sentToday >=
                      threadMailboxRecord.dailySendCap ? (
                    <div className="inbox-notice warn">
                      <strong className="mono">{threadMailboxRecord.email}</strong>{" "}
                      reached its daily send cap ({threadMailboxRecord.sentToday}
                      /{threadMailboxRecord.dailySendCap}). Switched to an
                      available address below.
                    </div>
                  ) : null}

                  {sendableMailboxes.length > 0 ? (
                    <div className="from-bar">
                      <div className="from-picker-wrap">
                        <label htmlFor="inbox-from-select" className="from-label">
                          From
                        </label>
                        <select
                          id="inbox-from-select"
                          className="from-select"
                          value={resolvedReplyMailbox?.id ?? ""}
                          onChange={(e) =>
                            setReplyFromByThread((prev) => ({
                              ...prev,
                              [detailThread.id]: e.target.value,
                            }))
                          }
                        >
                          {sendableMailboxes.map((mb) => {
                            const rem = Math.max(
                              0,
                              mb.dailySendCap - mb.sentToday,
                            );
                            const disabled = mb.status !== "ACTIVE" || rem === 0;
                            const tag =
                              mb.ownership === "SHARED"
                                ? "Shared"
                                : mb.visibility === "PRIVATE"
                                  ? "Private"
                                  : "Personal";
                            const capLabel =
                              mb.status === "PAUSED"
                                ? "Paused"
                                : rem === 0
                                  ? "Daily cap reached"
                                  : `${rem} left today`;
                            return (
                              <option
                                key={mb.id}
                                value={mb.id}
                                disabled={disabled}
                              >
                                {mb.displayName} &lt;{mb.email}&gt; · {tag} ·{" "}
                                {capLabel}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      {resolvedReplyMailbox ? (
                        <span
                          className={`mini-tag tabular${resolvedReplyMailbox.sentToday >= resolvedReplyMailbox.dailySendCap ? " danger" : resolvedReplyMailbox.status === "PAUSED" ? " paused" : " ok"}`}
                        >
                          {resolvedReplyMailbox.sentToday}/
                          {resolvedReplyMailbox.dailySendCap} today
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  <label htmlFor="inbox-reply-box" className="sr-only">
                    Reply directly in thread
                  </label>
                  <textarea
                    id="inbox-reply-box"
                    rows={4}
                    className="textarea"
                    placeholder={`Write your reply to ${detailProspect?.contactName || detailProspect?.businessName || detailThread.contactEmail || "this contact"}...`}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                  />

                  {includeSignature && resolvedReplyMailbox?.signatureText ? (
                    <div
                      className="sig-box"
                      aria-label="Email signature preview"
                    >
                      {resolvedReplyMailbox.signatureText}
                    </div>
                  ) : null}

                  {replyError ? (
                    <div className="inline-alert" role="alert">
                      {replyError}
                    </div>
                  ) : null}
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "12px",
                    }}
                  >
                    {resolvedReplyMailbox?.signatureText ? (
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={includeSignature}
                          onChange={(e) => setIncludeSignature(e.target.checked)}
                        />
                        <span>Append address signature</span>
                      </label>
                    ) : (
                      <span />
                    )}
                    <button
                      type="submit"
                      className="btn btn-accent"
                      disabled={sendingReply || !replyText.trim()}
                    >
                      {sendingReply ? "Sending…" : "Send reply"}
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : null}
        </div>
      </div>

      <ManageAddressesModal
        open={manageOpen}
        initialTab={manageInitialTab}
        session={session}
        members={members}
        mailboxes={mailboxes}
        domains={domains}
        onClose={() => setManageOpen(false)}
        onChanged={async () => {
          await Promise.all([loadMailboxes(), loadThreads(selection, filter)]);
        }}
        onToast={onToast}
      />

      <ComposeEmailModal
        open={composeOpen}
        sendableMailboxes={sendableMailboxes}
        defaultMailboxId={defaultSendableMailbox?.id ?? null}
        onClose={() => setComposeOpen(false)}
        onSent={async (newThread) => {
          if (newThread.mailboxId) {
            setSelection({ kind: "mailbox", mailboxId: newThread.mailboxId });
          } else {
            setSelection({ kind: "scope", scope: "all" });
          }
          setFilter("all");
          setSelectedThreadId(newThread.id);
          await loadMailboxes();
        }}
        onToast={onToast}
      />
    </section>
  );
}
