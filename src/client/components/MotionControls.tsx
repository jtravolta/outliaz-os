import { useEffect, useRef, useState } from "react";
import {
  useAppearance,
  useGlideIndicator,
  usePresence,
  type MotionSpeed,
} from "../lib/motion";

const SPEED_OPTIONS: Array<{
  value: MotionSpeed;
  label: string;
  title: string;
}> = [
  { value: 0.5, label: "0.5×", title: "Slow-mo (inspect springs)" },
  { value: 1, label: "1×", title: "Balanced & silky (200–350ms)" },
  { value: 1.5, label: "1.5×", title: "Snappy" },
];

export function ThemeModeSwitch({
  className = "",
}: {
  className?: string;
}) {
  const { theme, toggleTheme } = useAppearance();
  const isLight = theme === "light";

  return (
    <span className={`o-tip-host${className ? ` ${className}` : ""}`}>
      <button
        type="button"
        id="themeModeSwitch"
        className="o-theme-switch"
        data-theme={theme}
        aria-label={isLight ? "Switch to dark theme" : "Switch to light theme"}
        aria-pressed={isLight}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          toggleTheme({
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
          });
        }}
      >
        <span className="o-theme-thumb" aria-hidden="true" />
        <span className="o-theme-icon" data-icon="sun" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
          </svg>
        </span>
        <span className="o-theme-icon" data-icon="moon" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
          </svg>
        </span>
      </button>
      <span className="o-tip" role="tooltip">
        {isLight ? "Dark mode" : "Light mode"}
      </span>
    </span>
  );
}

export function MotionToggleMenu({
  onReplay,
}: {
  onReplay?: () => void;
}) {
  const {
    motionSpeed,
    reducedMotion,
    setMotionSpeed,
    toggleReducedMotion,
    replayEntrance,
  } = useAppearance();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const { mounted, phase } = usePresence(open, 180);
  const { containerRef: segRef, rect: segRect } =
    useGlideIndicator<HTMLDivElement>(String(motionSpeed), [mounted]);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: PointerEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    }

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function handleReplay() {
    replayEntrance();
    onReplay?.();
    setOpen(false);
  }

  return (
    <div ref={wrapRef} className="o-menu-wrap">
      <span className="o-tip-host">
        <button
          type="button"
          id="motionMenuTrigger"
          className={`icon-btn${open ? " is-active" : ""}`}
          aria-label="Motion settings"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((prev) => !prev)}
          style={{ width: "34px", padding: 0 }}
        >
          <svg
            className="o-icon"
            viewBox="0 0 24 24"
            aria-hidden="true"
            style={{ width: "16px", height: "16px" }}
          >
            <line x1="21" x2="14" y1="4" y2="4" />
            <line x1="10" x2="3" y1="4" y2="4" />
            <line x1="21" x2="12" y1="12" y2="12" />
            <line x1="8" x2="3" y1="12" y2="12" />
            <line x1="21" x2="16" y1="20" y2="20" />
            <line x1="12" x2="3" y1="20" y2="20" />
            <line x1="14" x2="14" y1="2" y2="6" />
            <line x1="8" x2="8" y1="10" y2="14" />
            <line x1="16" x2="16" y1="18" y2="22" />
          </svg>
        </button>
        {!open ? (
          <span className="o-tip" role="tooltip">
            Motion settings
          </span>
        ) : null}
      </span>

      {mounted ? (
        <div
          id="motionSettingsPopover"
          className="o-motion-menu"
          data-state={phase}
          role="dialog"
          aria-label="Motion settings"
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: "10px",
            }}
          >
            <span
              style={{
                fontSize: "12.5px",
                fontWeight: 600,
                color: "var(--text-primary)",
              }}
            >
              Fluid motion
            </span>
            <span
              className="mono"
              style={{
                fontSize: "11px",
                color: "var(--text-muted)",
              }}
            >
              {reducedMotion ? "Reduced" : `${motionSpeed}× pace`}
            </span>
          </div>

          <div
            style={{
              fontSize: "11.5px",
              color: "var(--text-muted)",
              marginBottom: "6px",
            }}
          >
            Animation pace
          </div>

          <div
            ref={segRef}
            className="o-seg"
            role="radiogroup"
            aria-label="Animation pace"
          >
            {segRect.visible ? (
              <span
                className="o-seg-pill"
                data-instant={segRect.instant ? "true" : "false"}
                style={{
                  transform: `translateX(${segRect.x}px)`,
                  width: `${segRect.width}px`,
                }}
                aria-hidden="true"
              />
            ) : null}

            {SPEED_OPTIONS.map((opt) => {
              const active = motionSpeed === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-glide-key={String(opt.value)}
                  data-active={active ? "true" : "false"}
                  className="o-seg-btn"
                  title={opt.title}
                  onClick={() => setMotionSpeed(opt.value)}
                >
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              marginTop: "14px",
              paddingTop: "12px",
              borderTop: "1px solid var(--border-hairline)",
            }}
          >
            <div>
              <div
                style={{
                  fontSize: "12.5px",
                  fontWeight: 500,
                  color: "var(--text-primary)",
                }}
              >
                Reduce motion
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
                Instant state changes
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={reducedMotion}
              aria-label="Reduce motion"
              className="o-switch"
              onClick={toggleReducedMotion}
            >
              <span className="o-switch-thumb" aria-hidden="true" />
            </button>
          </div>

          <div
            style={{
              marginTop: "12px",
              paddingTop: "12px",
              borderTop: "1px solid var(--border-hairline)",
            }}
          >
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ width: "100%" }}
              onClick={handleReplay}
            >
              <svg
                className="o-icon"
                viewBox="0 0 24 24"
                aria-hidden="true"
                style={{ width: "14px", height: "14px" }}
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              <span>Replay entrance</span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
