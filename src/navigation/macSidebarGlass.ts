import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useState } from "react";

type Rect = Pick<DOMRectReadOnly, "x" | "y" | "width" | "height">;

type GeometryInput = {
  sidebar: Rect;
  primary: Rect;
  viewport: Rect;
  scrollport: Rect;
  selected: Rect | null;
  destination: string | null;
  collapsed: boolean;
};

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

export function sidebarGlassGeometry({ sidebar, primary, viewport, scrollport, selected, destination, collapsed }: GeometryInput) {
  const panel = { x: sidebar.x + 4, y: sidebar.y + 4, width: sidebar.width - 8, height: sidebar.height - 8 };
  const rail = collapsed ? intersect(primary, scrollport) : panel;
  const track = rail && intersect(rail, viewport);
  const visible = track && intersect(track, scrollport);
  const lens = selected && visible ? intersect(selected, visible) : null;
  return { track, lens, destination, collapsed };
}

export function useMacSidebarGlass(enabled: boolean, native: boolean) {
  const [sidebar, setSidebar] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !sidebar) return;
    const primary = sidebar.querySelector<HTMLElement>(".sidebar-primary");
    const body = sidebar.querySelector<HTMLElement>(".sidebar-body");
    if (!primary || !body) return;

    let frame = 0;
    let active = true;
    let inFlight = false;
    let last = "";
    let pending: ReturnType<typeof sidebarGlassGeometry> | null | undefined;
    async function flush() {
      if (inFlight || pending === undefined) return;
      inFlight = true;
      const geometry = pending;
      pending = undefined;
      try {
        const rendered = await invoke<boolean>("set_macos_sidebar_glass", { geometry });
        if (active) sidebar?.toggleAttribute("data-native-sidebar-glass", rendered);
      } catch {
        if (active) sidebar?.removeAttribute("data-native-sidebar-glass");
      } finally {
        inFlight = false;
        if (pending !== undefined) void flush();
      }
    }

    function measure() {
      frame = 0;
      if (!sidebar || !primary || !body || !active) return;
      const selected = primary.querySelector<HTMLElement>("[data-mac-nav-current]");
      const bounds = sidebar.getBoundingClientRect();
      const geometry = sidebarGlassGeometry({
        sidebar: bounds,
        primary: primary.getBoundingClientRect(),
        viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
        scrollport: body.getBoundingClientRect(),
        selected: selected?.getBoundingClientRect() ?? null,
        destination: selected?.dataset.macNavCurrent ?? null,
        collapsed: Boolean(sidebar.parentElement?.classList.contains("sidebar-is-collapsed")),
      });
      const snapshot = JSON.stringify(geometry);
      if (snapshot === last) return;
      last = snapshot;
      const track = geometry.track;
      sidebar.toggleAttribute("data-sidebar-track-visible", Boolean(track));
      if (track) {
        sidebar.style.setProperty("--mac-sidebar-track-x", `${track.x - bounds.x}px`);
        sidebar.style.setProperty("--mac-sidebar-track-y", `${track.y - bounds.y}px`);
        sidebar.style.setProperty("--mac-sidebar-track-width", `${track.width}px`);
        sidebar.style.setProperty("--mac-sidebar-track-height", `${track.height}px`);
      }
      const lens = geometry.lens;
      sidebar.toggleAttribute("data-sidebar-lens-visible", Boolean(lens));
      if (lens) {
        sidebar.style.setProperty("--mac-sidebar-lens-x", `${lens.x - bounds.x}px`);
        sidebar.style.setProperty("--mac-sidebar-lens-y", `${lens.y - bounds.y}px`);
        sidebar.style.setProperty("--mac-sidebar-lens-width", `${lens.width}px`);
        sidebar.style.setProperty("--mac-sidebar-lens-height", `${lens.height}px`);
      }
      if (native) {
        pending = geometry;
        void flush();
      }
    }

    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    for (const element of [sidebar, primary, body]) resize.observe(element);
    const mutation = new MutationObserver(schedule);
    mutation.observe(primary, { attributes: true, attributeFilter: ["data-mac-nav-current"], childList: true, subtree: true });
    if (sidebar.parentElement) mutation.observe(sidebar.parentElement, { attributes: true, attributeFilter: ["class"] });
    const preferences = ["(prefers-reduced-motion: reduce)", "(prefers-reduced-transparency: reduce)", "(prefers-contrast: more)"]
      .map((query) => matchMedia(query));
    const refresh = () => { last = ""; schedule(); };
    preferences.forEach((preference) => preference.addEventListener("change", refresh));
    body.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    measure();

    return () => {
      active = false;
      if (frame) cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      preferences.forEach((preference) => preference.removeEventListener("change", refresh));
      body.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      sidebar.removeAttribute("data-native-sidebar-glass");
      if (native) {
        pending = null;
        void flush();
      }
    };
  }, [enabled, native, sidebar]);
  return setSidebar;
}
