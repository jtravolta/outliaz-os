import { useEffect, useState } from "react";
import {
  ApiError,
  inboxApi,
  type InboxThread,
  type MailboxRecord,
} from "../api/client";
import { usePresence } from "../lib/motion";

export interface ComposeEmailModalProps {
  open: boolean;
  sendableMailboxes: MailboxRecord[];
  defaultMailboxId: string | null;
  onClose: () => void;
  onSent: (thread: InboxThread) => Promise<void> | void;
  onToast: (message: string) => void;
}

export function ComposeEmailModal({
  open,
  sendableMailboxes,
  defaultMailboxId,
  onClose,
  onSent,
  onToast,
}: ComposeEmailModalProps) {
  const { mounted, phase } = usePresence(open, 220);
  const [mailboxId, setMailboxId] = useState("");
  const [toEmail, setToEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [includeSignature, setIncludeSignature] = useState(true);
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setToEmail("");
    setContactName("");
    setSubject("");
    setBody("");
    setIncludeSignature(true);
    const activeDefault =
      sendableMailboxes.find(
        (m) =>
          m.id === defaultMailboxId &&
          m.status === "ACTIVE" &&
          m.sentToday < m.dailySendCap,
      ) ??
      sendableMailboxes.find(
        (m) => m.status === "ACTIVE" && m.sentToday < m.dailySendCap,
      ) ??
      sendableMailboxes[0];
    setMailboxId(activeDefault?.id ?? "");
  }, [open, defaultMailboxId, sendableMailboxes]);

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

  if (!mounted) return null;

  const chosen = sendableMailboxes.find((m) => m.id === mailboxId) ?? null;
  const canSendNow = Boolean(
    chosen && chosen.status === "ACTIVE" && chosen.sentToday < chosen.dailySendCap,
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!chosen || !canSendNow) return;
    setSending(true);
    setErrorMsg(null);
    try {
      const res = await inboxApi.compose({
        mailboxId: chosen.id,
        toEmail: toEmail.trim(),
        contactName: contactName.trim() || undefined,
        subject: subject.trim(),
        body: body.trim(),
        includeSignature,
      });
      onToast(`Email sent from ${chosen.email}`);
      await onSent(res.thread);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : "Unable to send email.",
      );
    } finally {
      setSending(false);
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
        id="composeEmailModal"
        className="detail-modal"
        style={{ maxWidth: "620px" }}
        role="dialog"
        aria-modal="true"
        aria-label="Compose new email"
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
              New email
            </h2>
            <p
              style={{
                margin: "4px 0 0",
                fontSize: "13px",
                color: "var(--text-muted)",
              }}
            >
              Send a 1:1 email from any active address you have access to.
            </p>
          </div>
          <button
            type="button"
            className="close-btn"
            onClick={onClose}
            aria-label="Close compose"
          >
            ✕
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="settings-body" style={{ gap: "16px" }}>
            {errorMsg ? (
              <div className="inline-alert" role="alert">
                {errorMsg}
              </div>
            ) : null}

            <div>
              <label htmlFor="compose-from" className="field-sublabel">
                From address
              </label>
              <select
                id="compose-from"
                className="select select-sm"
                style={{ width: "100%" }}
                value={mailboxId}
                onChange={(e) => setMailboxId(e.target.value)}
                required
              >
                {sendableMailboxes.map((mb) => {
                  const rem = Math.max(0, mb.dailySendCap - mb.sentToday);
                  const disabled = mb.status !== "ACTIVE" || rem === 0;
                  const tag =
                    mb.ownership === "SHARED"
                      ? "Shared"
                      : mb.visibility === "PRIVATE"
                        ? "Private"
                        : "Personal";
                  const capText =
                    mb.status === "PAUSED"
                      ? "Paused"
                      : rem === 0
                        ? "Daily cap reached"
                        : `${rem} left today`;
                  return (
                    <option key={mb.id} value={mb.id} disabled={disabled}>
                      {mb.displayName} &lt;{mb.email}&gt; · {tag} · {capText}
                    </option>
                  );
                })}
              </select>
            </div>

            <div className="field-grid-2">
              <div>
                <label htmlFor="compose-to" className="field-sublabel">
                  Recipient email
                </label>
                <input
                  id="compose-to"
                  type="email"
                  className="input input-sm"
                  placeholder="prospect@company.com"
                  value={toEmail}
                  onChange={(e) => setToEmail(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="compose-name" className="field-sublabel">
                  Company / Contact name
                </label>
                <input
                  id="compose-name"
                  className="input input-sm"
                  placeholder="Optional"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label htmlFor="compose-subject" className="field-sublabel">
                Subject
              </label>
              <input
                id="compose-subject"
                className="input input-sm"
                placeholder="Quick note"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                required
              />
            </div>

            <div>
              <label htmlFor="compose-body" className="field-sublabel">
                Message
              </label>
              <textarea
                id="compose-body"
                rows={5}
                className="textarea"
                placeholder="Write your email…"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                required
              />
            </div>

            {chosen?.signatureText ? (
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                    fontSize: "12.5px",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={includeSignature}
                    onChange={(e) => setIncludeSignature(e.target.checked)}
                  />
                  <span>Append signature ({chosen.email})</span>
                </label>
                {includeSignature ? (
                  <div className="sig-box">{chosen.signatureText}</div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="modal-footer">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-accent btn-sm"
              disabled={sending || !canSendNow || !toEmail.trim() || !subject.trim() || !body.trim()}
            >
              {sending ? "Sending…" : "Send email"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
