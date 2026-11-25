import { useEffect, useState } from "react";

export type PresencePhase = "open" | "closing" | "closed";

function shouldSkipExitAnimation(): boolean {
  if (typeof window === "undefined") return true;
  if (typeof navigator !== "undefined" && !navigator.userAgent.includes("Windows")) return true;
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

/**
 * Keeps popups and dropdowns mounted during their exit keyframe animation.
 * Entrance uses deterministic CSS @keyframes on mount so WebView2 / React 18
 * batching never skips the opening transition.
 */
export function useAnimatedPresence(open: boolean, exitMs = 170): {
  mounted: boolean;
  phase: PresencePhase;
} {
  const [phase, setPhase] = useState<PresencePhase>(open ? "open" : "closed");

  useEffect(() => {
    if (open) {
      setPhase("open");
      return;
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
    phase: open ? "open" : phase,
  };
}
