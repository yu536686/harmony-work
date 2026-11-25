import { useEffect, useState } from "react";

export type PresencePhase = "entering" | "open" | "closing" | "closed";

function shouldSkipExitAnimation(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof navigator !== "undefined" && !navigator.userAgent.includes("Windows")) return true;
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * Keeps a popup or dropdown mounted briefly while closing so spring exit
 * transitions play cleanly on Windows without delaying unit tests or reduced-motion users.
 */
export function useAnimatedPresence(open: boolean, exitMs = 175): {
  mounted: boolean;
  phase: PresencePhase;
} {
  const [phase, setPhase] = useState<PresencePhase>(open ? "open" : "closed");

  useEffect(() => {
    if (open) {
      setPhase("entering");
      const frame = requestAnimationFrame(() => setPhase("open"));
      return () => cancelAnimationFrame(frame);
    }

    if (shouldSkipExitAnimation()) {
      setPhase("closed");
      return;
    }

    setPhase((current) => (current === "closed" ? "closed" : "closing"));
    const timer = window.setTimeout(() => setPhase("closed"), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);

  return {
    mounted: open || phase === "closing",
    phase: open ? (phase === "entering" ? "entering" : "open") : phase,
  };
}
