import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { humanLabel } from "../../shared/taxonomy";
import {
  ApiError,
  inboxApi,
  type InboxMessage,
  type InboxProspectSummary,
  type InboxThread,
  type WorkspaceMember,
} from "../api/client";

export type InboxFilter = "all" | "unread" | "mine" | "bounces";

export interface InboxPageProps {
  members: WorkspaceMember[];
  onUnreadCountChange: (count: number) => void;
  onToast: (message: string) => void;
}

const FILTER_OPTIONS: Array<{ id: InboxFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "mine", label: "Mine" },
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

export function InboxPage({
  members,
  onUnreadCountChange,
  onToast,
}: InboxPageProps) {
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [threads, setThreads] = useState<InboxThread[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [detailThread, setDetailThread] = useState<InboxThread | null>(null);
  const [detailMessages, setDetailMessages] = useState<InboxMessage[]>([]);
  const [detailProspect, setDetailProspect] =
    useState<InboxProspectSummary | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [replyText, setReplyText] = useState("");
  const [sendingReply, setSendingReply] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);

  const detailReqRef = useRef(0);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === "ACTIVE"),
    [members],
  );

  const loadThreads = useCallback(
    async (activeFilter: InboxFilter) => {
      setLoading(true);
      try {
        const res = await inboxApi.list(activeFilter);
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
    void loadThreads(filter);
  }, [filter, loadThreads]);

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
    [onToast, onUnreadCountChange],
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
      const res = await inboxApi.reply(detailThread.id, replyText.trim());
      setDetailMessages((prev) => [...prev, res.message]);
      setDetailThread((prev) => (prev ? { ...prev, ...res.thread } : res.thread));
      setReplyText("");
      onToast("Reply sent");
      void loadThreads(filter);
    } catch (err) {
      setReplyError(
        err instanceof ApiError ? err.message : "Unable to send reply.",
      );
    } finally {
      setSendingReply(false);
    }
  }

  return (
    <section
      id="view-inbox"
      style={{ display: "flex", flexDirection: "column", gap: "28px" }}
    >
      <div className="page-head">
        <div>
          <h1>Reply Inbox</h1>
          <p>
            Every prospect reply lands here in real time and automatically
            pauses active follow-ups.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadThreads(filter)}
          >
            Refresh
          </button>
        </div>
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

      <div className="split-2">
        {/* Thread List */}
        <div className="surface-card" id="inboxList">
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
                      <span
                        style={{ fontSize: "12px", color: "var(--text-muted)" }}
                      >
                        {thread.assignedUserName || "Unassigned"}
                      </span>
                      <span
                        style={{
                          fontSize: "11.5px",
                          color: statusInfo.dot,
                          fontWeight: 500,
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

        {/* Conversation Detail */}
        <div
          className="surface-card panel-pad"
          id="inboxDetail"
          style={{ display: "flex", flexDirection: "column", gap: "24px" }}
        >
          {!selectedThreadId ? (
            <div className="empty-state">
              <h2>Select a conversation</h2>
              <p>
                Choose a thread on the left to review the full message history,
                reassign a team seat, or reply directly.
              </p>
            </div>
          ) : detailLoading && !detailThread ? (
            <div className="empty-state">
              <p>Loading conversation…</p>
            </div>
          ) : detailThread ? (
            <>
              {/* Thread Header */}
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: "16px",
                  paddingBottom: "20px",
                  borderBottom: "1px solid var(--border-hairline)",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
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
                        borderColor: "rgba(52, 211, 153, 0.35)",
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
                      fontSize: "12.5px",
                      color: "var(--text-muted)",
                      marginTop: "4px",
                    }}
                  >
                    {[
                      detailProspect?.contactName,
                      detailProspect?.contactEmail || detailThread.contactEmail,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "10px",
                    flexShrink: 0,
                  }}
                >
                  <label
                    htmlFor="inbox-seat-select"
                    style={{ fontSize: "12.5px", color: "var(--text-muted)" }}
                  >
                    Assigned seat
                  </label>
                  <select
                    id="inbox-seat-select"
                    className="select select-sm"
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
                  <div className="well" style={{ color: "var(--text-secondary)" }}>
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
                            gap: "12px",
                            fontSize: "12.5px",
                          }}
                        >
                          <div style={{ color: "var(--text-secondary)" }}>
                            <strong style={{ color: "var(--text-primary)" }}>
                              {isOutbound ? "You" : msg.fromEmail}
                            </strong>{" "}
                            <span>→ {msg.toEmail}</span>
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
                            fontSize: "14px",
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
                    paddingTop: "16px",
                    borderTop: "1px solid var(--border-hairline)",
                  }}
                >
                  <label htmlFor="inbox-reply-box" className="field-label">
                    <span>Reply directly in thread</span>
                  </label>
                  <textarea
                    id="inbox-reply-box"
                    rows={4}
                    className="textarea"
                    placeholder="Write your reply to continue the conversation..."
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                  />
                  {replyError ? (
                    <div className="inline-alert" role="alert">
                      {replyError}
                    </div>
                  ) : null}
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "flex-end",
                    }}
                  >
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
    </section>
  );
}
