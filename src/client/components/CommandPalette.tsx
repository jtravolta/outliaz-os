import { useEffect, useRef, useState } from "react";
import type { PrimaryTab } from "./TopNav";

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onSelectTab: (tab: PrimaryTab) => void;
  onNewProspect: () => void;
  onOpenSettings: () => void;
  onToggleSending?: () => void;
  sendingEnabled: boolean;
  unreadCount: number;
  canToggleSending: boolean;
}

interface CommandItem {
  id: string;
  label: string;
  shortcut?: string;
  accent?: boolean;
  action: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onSelectTab,
  onNewProspect,
  onOpenSettings,
  onToggleSending,
  sendingEnabled,
  unreadCount,
  canToggleSending,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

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

  const items: CommandItem[] = [
    {
      id: "tab-prospects",
      label: "Prospects",
      shortcut: "G P",
      action: () => {
        onSelectTab("prospects");
        onClose();
      },
    },
    {
      id: "tab-inbox",
      label:
        unreadCount > 0
          ? `Reply Inbox (${unreadCount} waiting)`
          : "Reply Inbox",
      shortcut: "G I",
      action: () => {
        onSelectTab("inbox");
        onClose();
      },
    },
    {
      id: "tab-sequences",
      label: "Sequences & Offers",
      shortcut: "G S",
      action: () => {
        onSelectTab("sequences");
        onClose();
      },
    },
    {
      id: "tab-sourcing",
      label: "Sourcing & Imports",
      shortcut: "G U",
      action: () => {
        onSelectTab("sourcing");
        onClose();
      },
    },
    {
      id: "tab-reports",
      label: "Reports & Analytics",
      shortcut: "G R",
      action: () => {
        onSelectTab("reports");
        onClose();
      },
    },
    {
      id: "action-new-prospect",
      label: "New prospect",
      shortcut: "N",
      action: () => {
        onSelectTab("prospects");
        onNewProspect();
        onClose();
      },
    },
    {
      id: "action-settings",
      label: "Workspace Settings",
      shortcut: ",",
      action: () => {
        onOpenSettings();
        onClose();
      },
    },
  ];

  if (canToggleSending && onToggleSending) {
    items.push({
      id: "action-toggle-sending",
      label: sendingEnabled
        ? "Pause Workspace Sending"
        : "Resume Workspace Sending",
      shortcut: "⌘⇧S",
      accent: true,
      action: () => {
        onToggleSending();
        onClose();
      },
    });
  }

  const normalized = query.trim().toLowerCase();
  const filtered = normalized
    ? items.filter((item) => item.label.toLowerCase().includes(normalized))
    : items;

  return (
    <div
      className="modal-backdrop cmd-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="cmd-box"
        role="dialog"
        aria-modal="true"
        aria-label="Quick jump command palette"
      >
        <div
          style={{
            padding: "14px 18px",
            borderBottom: "1px solid var(--border-hairline)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
          }}
        >
          <input
            ref={inputRef}
            type="text"
            aria-label="Filter views and actions"
            placeholder="Jump to workspace view or action..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{
              flex: 1,
              background: "transparent",
              border: "none",
              outline: "none",
              fontSize: "14px",
              color: "var(--text-primary)",
            }}
          />
          <button type="button" onClick={onClose} className="kbd">
            Esc
          </button>
        </div>

        <div
          style={{
            padding: "10px",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
          }}
        >
          {filtered.length === 0 ? (
            <div
              style={{
                padding: "16px",
                fontSize: "13.5px",
                color: "var(--text-muted)",
                textAlign: "center",
              }}
            >
              No matching views or actions.
            </div>
          ) : (
            filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                className="cmd-item"
                onClick={item.action}
              >
                <span style={item.accent ? { color: "var(--accent)" } : undefined}>
                  {item.label}
                </span>
                {item.shortcut ? (
                  <span className="kbd">{item.shortcut}</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
