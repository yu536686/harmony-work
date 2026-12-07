import { useCallback, useEffect, useState } from "react";
import { loadHarvisTasks, subscribeHarvisTasks, type HarvisTaskKind } from "../../services/tauri/creative";
import { needsHarvisRefresh, refreshHarvisTasks } from "./harvisRefresh";
import { captureMarketingSession, subscribeMarketingSession } from "../../services/tauri/marketing";
import { useWindowsHarvisJobs } from "./useWindowsHarvisJobs";

export function useHarvisTasks(kind?: HarvisTaskKind, enabled = true, intervalMs = 8_000) {
  const [, setRevision] = useState(0);
  const session = captureMarketingSession();
  const localTasks = loadHarvisTasks(session);
  const managed = useWindowsHarvisJobs(enabled);
  const tasks = [...managed.jobs, ...localTasks.filter(item => !managed.jobs.some(job => job.taskId === item.taskId))]
    .sort((a, b) => b.createdAt - a.createdAt);
  useEffect(() => {
    const sync = () => setRevision(value => value + 1);
    const unsubscribe = subscribeHarvisTasks(sync);
    const unsubscribeSession = subscribeMarketingSession(sync);
    sync();
    return () => { unsubscribe(); unsubscribeSession(); };
  }, []);
  const refreshLocal = useCallback(() => refreshHarvisTasks(loadHarvisTasks(session).filter((task) => !kind || task.kind === kind), session), [kind, session.userId, session.generation]);
  const refresh = useCallback(async () => {
    const [native, legacy] = await Promise.all([managed.refresh(), refreshLocal()]);
    return [...native, ...legacy];
  }, [managed.refresh, refreshLocal]);
  const pendingKeys = localTasks.filter((task) => (!kind || task.kind === kind) && needsHarvisRefresh(task)).map((task) => JSON.stringify([task.kind, task.taskId])).sort().join(";");
  useEffect(() => {
    if (!enabled || !pendingKeys) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await refreshLocal();
      if (!disposed && intervalMs > 0) timer = setTimeout(() => void poll(), intervalMs);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [enabled, pendingKeys, refreshLocal, intervalMs]);
  return { tasks, refresh, session, managedJobs: managed.jobs };
}
