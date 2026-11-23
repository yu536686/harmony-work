import { invoke } from "@tauri-apps/api/core";
import type { ExecutionStep } from "./execution/types";

export function supportsNativeWorkbenchBrowser(): boolean {
  return /Windows/i.test(globalThis.navigator?.userAgent ?? "");
}

export function openNativeWorkbenchBrowser(url: string): Promise<void> {
  return invoke<void>("open_workbench_browser", { url });
}

export function browserAddress(input: string): string | null {
  const value = input.trim();
  if (!value || value.length > 4096 || /[\s\\]/.test(value)) return null;
  let target = value;
  if (!/^https?:\/\//i.test(value)) {
    const host = value.split(/[/?#]/, 1)[0];
    if (!/^(?:localhost|(?:[^\s:/@]+\.)+[^\s:/@]+)(?::\d{1,5})?$/i.test(host)) return null;
    target = (/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host) ? "http://" : "https://") + value;
  }
  try {
    const url = new URL(target);
    if (!url.hostname || url.hostname.replace(/\.$/, "").endsWith(".localhost") || url.username || url.password) return null;
    if (url.origin === globalThis.location?.origin) return null;
    return url.href;
  } catch {
    return null;
  }
}

export interface BrowserLink { url: string; title: string }

export function browserLinks(steps: readonly Pick<ExecutionStep, "name" | "input" | "result">[]): BrowserLink[] {
  const links = new Map<string, BrowserLink>();
  const add = (raw: unknown, title: unknown) => {
    if (links.size >= 12 || typeof raw !== "string" || !/^https?:\/\//i.test(raw)) return;
    const url = browserAddress(raw);
    if (!url || links.has(url)) return;
    links.set(url, { url, title: typeof title === "string" && title.trim() ? title.trim().slice(0, 140) : new URL(url).hostname });
  };
  for (const step of steps) {
    if (!/(?:browser|web_search|web_fetch)/i.test(step.name)) continue;
    const input = object(step.input);
    const arguments_ = object(input?.arguments) ?? input;
    add(arguments_?.url ?? arguments_?.final_url, arguments_?.title);
    if (!step.result || step.result.length > 64_000) continue;
    try {
      const root = object(JSON.parse(step.result));
      const result = object(root?.result) ?? root;
      const structured = object(result?.structuredContent) ?? result;
      if (!Array.isArray(structured?.sources)) continue;
      for (const raw of structured.sources) {
        const source = object(raw);
        add(source?.url, source?.title);
      }
    } catch {
      // A text-only tool result is not a source payload.
    }
  }
  return [...links.values()];
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export type PaneSurface = { tab: string; url: string; bounds: { x: number; y: number; width: number; height: number } };
export type PaneControl = "back" | "forward" | "reload" | "stop" | "close";
export interface PaneEvent {
  tab: string;
  phase: "loading" | "done" | "state" | "new_tab";
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  error: number | null;
}

let nativeQueue = Promise.resolve();
function nativeCommand(command: string, args: Record<string, unknown>) {
  const result = nativeQueue.then(() => invoke<void>(command, args));
  nativeQueue = result.then(() => {}, () => {});
  return result;
}

export const syncBrowserPane = (surface: PaneSurface | null) => nativeCommand("sync_workbench_browser", { surface });
export const controlBrowserPane = (tab: string, control: PaneControl) => nativeCommand("control_workbench_browser", { tab, control });
