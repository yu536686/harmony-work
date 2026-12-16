import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WindowsHarvisTask } from "../../services/tauri/creative";
import { captureMarketingSession, isCurrentMarketingSession, subscribeMarketingSession } from "../../services/tauri/marketing";

export function supportsWindowsHarvisJobs() {
  return /(Windows|Macintosh|Mac OS X)/i.test(globalThis.navigator?.userAgent ?? "") && isTauri();
}

export function useWindowsHarvisJobs(enabled: boolean, sessionId?: string) {
  const [snapshot, setSnapshot] = useState<{ key: string; jobs: WindowsHarvisTask[] }>({ key: "", jobs: [] });
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const [, bumpAccount] = useState(0);
  const request = useRef(0);
  const session = captureMarketingSession();
  const key = enabled && supportsWindowsHarvisJobs()
    ? JSON.stringify([session.userId, session.generation, sessionId ?? null]) : "";
  const refresh = useCallback(async () => {
    if (!key || !session.userId) return [];
    const owner = captureMarketingSession();
    if (owner.userId !== session.userId || owner.generation !== session.generation) return [];
    const serial = ++request.current;
    try {
      const jobs = await invoke<WindowsHarvisTask[]>("windows_harvis_jobs", { sessionId: sessionId ?? null });
      if (serial === request.current && isCurrentMarketingSession(owner)) {
        setSnapshot({ key, jobs });
      }
      return jobs;
    } catch {
      return [];
    }
  }, [key, sessionId, session.generation, session.userId]);

  useEffect(() => {
    if (!enabled || !supportsWindowsHarvisJobs()) return;
    return subscribeMarketingSession(() => bumpAccount(value => value + 1));
  }, [enabled]);

  useEffect(() => {
    if (!key) return;
    let disposed = false;
    const owner = captureMarketingSession();
    const unlisten = listen("windows-harvis-jobs-changed", () => { if (!disposed) void refresh(); });
    const stopError = sessionId ? listen<string>(`windows-harvis-error-${sessionId}`, event => {
      if (!disposed && isCurrentMarketingSession(owner)) setNotice({key, text: event.payload});
    }) : null;
    void refresh();
    return () => {
      disposed = true;
      request.current++;
      void unlisten.then(stop => stop()).catch(() => {});
      void stopError?.then(stop => stop()).catch(() => {});
    };
  }, [key, refresh, sessionId]);

  return {
    jobs: snapshot.key === key ? snapshot.jobs : [],
    error: notice?.key === key ? notice?.text : undefined,
    refresh,
  };
}
