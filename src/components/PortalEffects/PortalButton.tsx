import { useEffect, useRef, type ButtonHTMLAttributes, type PointerEvent, type MutableRefObject } from "react";

import { portalEffectsEnabled } from "./portalLight";

type PortalButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  metal?: boolean;
  buttonRef?: MutableRefObject<HTMLButtonElement | null>;
};

export function pulsePortalButton(button: HTMLButtonElement | null) {
  if (button && !button.disabled) button.dispatchEvent(new Event("harmony:button-pulse"));
}

export default function PortalButton({ metal = false, buttonRef, className, children, onPointerDown, onClick, type = "button", ...props }: PortalButtonProps) {
  const host = useRef<HTMLButtonElement | null>(null);
  const renderer = useRef<ReturnType<typeof import("./liquidMetal").mountLiquidMetal>>(null);

  function flash(event?: PointerEvent<HTMLButtonElement>) {
    const button = host.current;
    if (!portalEffectsEnabled() || !button || button.disabled || !button.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce), (forced-colors: active)")?.matches) return;
    if (!event) renderer.current?.pulse();

    // The confirmation survives when a successful action replaces its button.
    const rect = button.getBoundingClientRect();
    const clip = document.createElement("span");
    const ripple = document.createElement("span");
    clip.className = "portal-button-clip";
    clip.setAttribute("aria-hidden", "true");
    clip.style.left = `${rect.left}px`;
    clip.style.top = `${rect.top}px`;
    clip.style.width = `${rect.width}px`;
    clip.style.height = `${rect.height}px`;
    clip.style.borderRadius = getComputedStyle(button).borderRadius;
    ripple.className = "portal-button-ripple";
    ripple.style.left = `${event ? event.clientX - rect.left : rect.width / 2}px`;
    ripple.style.top = `${event ? event.clientY - rect.top : rect.height / 2}px`;
    clip.append(ripple);
    document.body.append(clip);
    const animation = ripple.animate([
      { transform: "translate(-50%, -50%) scale(.08)", opacity: .64 },
      { transform: "translate(-50%, -50%) scale(1)", opacity: 0 },
    ], { duration: 440, easing: "cubic-bezier(.2,.8,.2,1)" });
    void animation.finished.then(() => clip.remove(), () => clip.remove());
  }

  useEffect(() => {
    const button = host.current;
    if (!button) return;
    const centerPulse = () => flash();
    button.addEventListener("harmony:button-pulse", centerPulse);
    return () => button.removeEventListener("harmony:button-pulse", centerPulse);
  }, []);

  useEffect(() => {
    const button = host.current;
    if (!portalEffectsEnabled() || !metal || !button || !window.matchMedia || !window.IntersectionObserver || !window.ResizeObserver) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active)");
    let generation = 0;
    let canvas: HTMLCanvasElement | null = null;

    const stop = () => {
      generation++;
      renderer.current?.dispose();
      renderer.current = null;
      canvas?.remove();
      canvas = null;
    };
    const update = async () => {
      stop();
      if (preference.matches || !button.getClientRects().length) return;
      const version = generation;
      try {
        const { mountLiquidMetal } = await import("./liquidMetal");
        if (version !== generation) return;
        canvas = document.createElement("canvas");
        canvas.className = "portal-metal-canvas";
        canvas.setAttribute("aria-hidden", "true");
        button.prepend(canvas);
        renderer.current = mountLiquidMetal(button, canvas);
        if (!renderer.current) stop();
      } catch {
        if (version === generation) stop();
      }
    };
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) void update();
      else stop();
    });
    visibility.observe(button);
    preference.addEventListener("change", update);
    return () => {
      visibility.disconnect();
      preference.removeEventListener("change", update);
      stop();
    };
  }, [metal]);

  return <button
    {...props}
    ref={(button) => {
      host.current = button;
      if (buttonRef) buttonRef.current = button;
    }}
    type={type}
    className={`portal-button portal-lit ${metal ? "portal-button-metal" : ""} ${className ?? ""}`}
    onPointerDown={(event) => {
      if (event.isPrimary && event.button === 0) flash(event);
      onPointerDown?.(event);
    }}
    onClick={(event) => {
      if (event.detail === 0) flash();
      onClick?.(event);
    }}
  >
    {children}
  </button>;
}
