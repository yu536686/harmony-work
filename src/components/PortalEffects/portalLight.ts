import { useEffect } from "react";

let themeHalo: Animation | undefined;

export function portalEffectsEnabled() {
  return document.documentElement.dataset.platform === "windows";
}

export function playThemeHalo(origin?: Pick<MouseEvent, "clientX" | "clientY">) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce), (forced-colors: active)")?.matches || !document.body.animate) return;
  const x = origin ? origin.clientX : window.innerWidth / 2;
  const y = origin ? origin.clientY : window.innerHeight / 2;
  themeHalo?.cancel();
  const halo = document.createElement("div");
  halo.className = "portal-theme-halo";
  halo.setAttribute("aria-hidden", "true");
  halo.style.setProperty("--halo-x", `${x}px`);
  halo.style.setProperty("--halo-y", `${y}px`);
  document.body.appendChild(halo);
  themeHalo = halo.animate([
    { clipPath: `circle(0 at ${x}px ${y}px)`, opacity: .82 },
    { clipPath: `circle(145vmax at ${x}px ${y}px)`, opacity: 0 },
  ], { duration: 620, easing: "cubic-bezier(.2,.75,.3,1)" });
  void themeHalo.finished.then(() => halo.remove(), () => halo.remove());
}

export function usePortalLight() {
  useEffect(() => {
    if (!portalEffectsEnabled()) return;
    let frame = 0;
    let pointer: PointerEvent;
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
      pointer = event;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const element = (pointer.target as Element).closest<HTMLElement>(".portal-lit");
        if (!element) return;
        const rect = element.getBoundingClientRect();
        element.style.setProperty("--portal-x", `${pointer.clientX - rect.left}px`);
        element.style.setProperty("--portal-y", `${pointer.clientY - rect.top}px`);
      });
    };
    document.addEventListener("pointermove", move, { passive: true });
    return () => {
      document.removeEventListener("pointermove", move);
      cancelAnimationFrame(frame);
      themeHalo?.cancel();
    };
  }, []);
}
