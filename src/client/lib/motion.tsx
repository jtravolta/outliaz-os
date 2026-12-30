import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

export type ThemeMode = "dark" | "light";
export type MotionSpeed = 0.5 | 1 | 1.5;

export const PREFERENCES_KEY = "outliaz-ui-v1";

export interface AppearanceState {
  theme: ThemeMode;
  collapsed: boolean;
  motionSpeed: MotionSpeed;
  reducedMotion: boolean;
}

export interface AppearanceContextValue extends AppearanceState {
  replayTick: number;
  toggleTheme: (origin?: { x: number; y: number } | null) => void;
  toggleSidebar: () => void;
  setMotionSpeed: (speed: MotionSpeed) => void;
  setReducedMotion: (reduced: boolean) => void;
  toggleReducedMotion: () => void;
  replayEntrance: () => void;
}

const DEFAULTS: AppearanceState = {
  theme: "dark",
  collapsed: false,
  motionSpeed: 1,
  reducedMotion: false,
};

const AppearanceContext = createContext<AppearanceContextValue | null>(null);

function parseSpeed(value: unknown): MotionSpeed {
  const num = Number(value);
  return num === 0.5 || num === 1.5 ? num : 1;
}

export function isReducedMotionActive(): boolean {
  if (typeof window === "undefined") return false;
  if (document.documentElement.dataset.motion === "reduced") return true;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function getMotionScale(): number {
  if (typeof window === "undefined") return 1;
  return parseSpeed(document.documentElement.dataset.motionSpeed);
}

function applyAppearance(next: AppearanceState) {
  const root = document.documentElement;
  root.dataset.theme = next.theme;
  root.classList.toggle("dark", next.theme === "dark");
  root.classList.toggle("light", next.theme === "light");
  root.dataset.sidebar = next.collapsed ? "collapsed" : "expanded";
  root.dataset.motion = next.reducedMotion ? "reduced" : "full";
  root.dataset.motionSpeed = String(next.motionSpeed);
  root.style.setProperty("--motion-scale", String(next.motionSpeed));

  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="color-scheme"]',
  );
  if (meta) meta.content = next.theme;
}

/**
 * Wraps visual mutations (like Light/Dark theme switching) in a circular
 * View Transition dissolve radiating from the clicked switch coordinates,
 * falling back cleanly when unsupported or under reduced motion.
 */
export function startSmoothTransition(
  update: () => void,
  origin?: { x: number; y: number } | null,
) {
  if (typeof document === "undefined" || isReducedMotionActive()) {
    update();
    return;
  }

  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };

  if (typeof doc.startViewTransition !== "function") {
    update();
    return;
  }

  if (origin) {
    document.documentElement.style.setProperty("--theme-x", `${origin.x}px`);
    document.documentElement.style.setProperty("--theme-y", `${origin.y}px`);
  }

  try {
    doc.startViewTransition(update);
  } catch {
    update();
  }
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppearanceState>(() => {
    if (typeof document === "undefined") return DEFAULTS;
    const root = document.documentElement;
    return {
      theme: root.dataset.theme === "light" ? "light" : "dark",
      collapsed: root.dataset.sidebar === "collapsed",
      motionSpeed: parseSpeed(root.dataset.motionSpeed),
      reducedMotion: root.dataset.motion === "reduced",
    };
  });
  const [replayTick, setReplayTick] = useState(0);

  useEffect(() => {
    applyAppearance(state);
  }, [state]);

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      if (event.key !== PREFERENCES_KEY) return;
      try {
        const parsed = JSON.parse(event.newValue ?? "null") as Record<
          string,
          unknown
        > | null;
        if (!parsed || typeof parsed !== "object") return;
        const next: AppearanceState = {
          theme: parsed.theme === "light" ? "light" : "dark",
          collapsed: parsed.collapsed === true,
          motionSpeed: parseSpeed(parsed.motionSpeed),
          reducedMotion: parsed.reducedMotion === true,
        };
        applyAppearance(next);
        setState(next);
      } catch {
        // Ignore corrupt storage values
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const persist = useCallback((next: AppearanceState) => {
    applyAppearance(next);
    setState(next);
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(next));
    } catch {
      // Appearance still works in-memory when storage is blocked
    }
  }, []);

  const toggleTheme = useCallback(
    (origin?: { x: number; y: number } | null) => {
      const next: AppearanceState = {
        ...state,
        theme: state.theme === "dark" ? "light" : "dark",
      };
      startSmoothTransition(() => persist(next), origin);
    },
    [state, persist],
  );

  const toggleSidebar = useCallback(() => {
    persist({ ...state, collapsed: !state.collapsed });
  }, [state, persist]);

  const setMotionSpeed = useCallback(
    (motionSpeed: MotionSpeed) => {
      persist({ ...state, motionSpeed });
    },
    [state, persist],
  );

  const setReducedMotion = useCallback(
    (reducedMotion: boolean) => {
      persist({ ...state, reducedMotion });
    },
    [state, persist],
  );

  const toggleReducedMotion = useCallback(() => {
    persist({ ...state, reducedMotion: !state.reducedMotion });
  }, [state, persist]);

  const replayEntrance = useCallback(() => {
    setReplayTick((n) => n + 1);
  }, []);

  return (
    <AppearanceContext.Provider
      value={{
        ...state,
        replayTick,
        toggleTheme,
        toggleSidebar,
        setMotionSpeed,
        setReducedMotion,
        toggleReducedMotion,
        replayEntrance,
      }}
    >
      {children}
    </AppearanceContext.Provider>
  );
}

export function useAppearance(): AppearanceContextValue {
  const ctx = useContext(AppearanceContext);
  if (!ctx) {
    throw new Error("useAppearance must be used inside <AppearanceProvider>");
  }
  return ctx;
}

/**
 * Two-phase presence hook so modals, drawers, sheets, and menus can animate
 * smoothly on both enter and exit before unmounting from the DOM.
 */
export function usePresence(open: boolean, exitMs = 220) {
  const [mounted, setMounted] = useState(open);
  const [phase, setPhase] = useState<"enter" | "exit">(open ? "enter" : "exit");

  useEffect(() => {
    if (open) {
      setMounted(true);
      let innerFrame = 0;
      const outerFrame = requestAnimationFrame(() => {
        innerFrame = requestAnimationFrame(() => setPhase("enter"));
      });
      return () => {
        cancelAnimationFrame(outerFrame);
        if (innerFrame) cancelAnimationFrame(innerFrame);
      };
    }

    setPhase("exit");
    const delay = isReducedMotionActive()
      ? 0
      : Math.round(exitMs / getMotionScale());

    if (delay <= 0) {
      setMounted(false);
      return;
    }

    const timer = window.setTimeout(() => setMounted(false), delay);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);

  return { mounted, phase, isOpen: phase === "enter" };
}

export interface GlideRect {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  instant: boolean;
}

/**
 * Measures the active element matching [data-glide-key="<activeKey>"] inside a
 * container to drive GPU-composited gliding pills and tab underlines.
 */
export function useGlideIndicator<T extends HTMLElement = HTMLElement>(
  activeKey: string | null,
  deps: unknown[] = [],
) {
  const containerRef = useRef<T | null>(null);
  const measuredOnceRef = useRef(false);
  const [rect, setRect] = useState<GlideRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
    instant: true,
  });

  const measure = useCallback(
    (forceInstant = false) => {
      const container = containerRef.current;
      if (!container || activeKey === null) {
        setRect((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const target = container.querySelector<HTMLElement>(
        `[data-glide-key="${CSS.escape(activeKey)}"]`,
      );
      if (!target) {
        setRect((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }

      const instant = forceInstant || !measuredOnceRef.current;
      measuredOnceRef.current = true;
      setRect({
        x: target.offsetLeft,
        y: target.offsetTop,
        width: target.offsetWidth,
        height: target.offsetHeight,
        visible: true,
        instant,
      });
    },
    [activeKey],
  );

  useLayoutEffect(() => {
    measure(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, ...deps]);

  useEffect(() => {
    const onResize = () => measure(true);
    window.addEventListener("resize", onResize);
    const container = containerRef.current;
    let observer: ResizeObserver | null = null;
    if (container && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => measure(true));
      observer.observe(container);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [measure]);

  return { containerRef, rect, remeasure: measure };
}

export function staggerStyle(index: number, cap = 6): CSSProperties {
  return {
    "--stagger": Math.min(Math.max(0, index), cap),
  } as CSSProperties;
}
