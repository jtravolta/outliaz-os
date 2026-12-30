import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAppearance,
  useGlideIndicator,
  usePresence,
} from "../lib/motion";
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
  const { theme, collapsed, toggleTheme, toggleSidebar } = useAppearance();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const { mounted, phase } = usePresence(open, 210);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [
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
      {
        id: "action-toggle-theme",
        label:
          theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme",
        shortcut: "T",
        action: () => {
          toggleTheme({
            x: Math.round(window.innerWidth / 2),
            y: Math.round(window.innerHeight / 3),
          });
          onClose();
        },
      },
      {
        id: "action-toggle-sidebar",
        label: collapsed ? "Expand sidebar rail" : "Collapse sidebar rail",
        shortcut: "[",
        action: () => {
          toggleSidebar();
          onClose();
        },
      },
    ];

    if (canToggleSending && onToggleSending) {
      list.push({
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

    return list;
  }, [
    canToggleSending,
    collapsed,
    onClose,
    onNewProspect,
    onOpenSettings,
    onSelectTab,
    onToggleSending,
    sendingEnabled,
    theme,
    toggleSidebar,
    toggleTheme,
    unreadCount,
  ]);

  const normalized = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      normalized
        ? items.filter((item) => item.label.toLowerCase().includes(normalized))
        : items,
    [items, normalized],
  );

  const clampedIndex =
    filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : -1;
  const activeItemId =
    clampedIndex >= 0 ? filtered[clampedIndex]?.id ?? null : null;

  const { containerRef: listRef, rect: highlightRect } =
    useGlideIndicator<HTMLDivElement>(activeItemId, [mounted, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (filtered.length === 0) return;

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      } else if (e.key === "Enter") {
        const chosen = filtered[Math.min(activeIndex, filtered.length - 1)];
        if (chosen) {
          e.preventDefault();
          chosen.action();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, filtered, activeIndex]);

  if (!mounted) return null;

  return (
    <div
      className="modal-backdrop cmd-backdrop"
      data-state={phase}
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

        <div ref={listRef} className="cmd-list" role="listbox">
          {highlightRect.visible ? (
            <span
              className="cmd-highlight"
              data-instant={highlightRect.instant ? "true" : "false"}
              style={{
                transform: `translateY(${highlightRect.y}px)`,
                height: `${highlightRect.height}px`,
              }}
              aria-hidden="true"
            />
          ) : null}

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
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === clampedIndex}
                data-glide-key={item.id}
                className="cmd-item"
                onMouseEnter={() => setActiveIndex(idx)}
                onFocus={() => setActiveIndex(idx)}
                onClick={item.action}
              >
                <span
                  style={
                    item.accent ? { color: "var(--accent-text)" } : undefined
                  }
                >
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
