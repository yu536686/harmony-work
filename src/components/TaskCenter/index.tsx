import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, CalendarClock, CheckCircle2, CircleAlert, FileOutput, Image, LayoutGrid, LoaderCircle, MessageSquare, RefreshCw, Search } from "lucide-react";
import { artifactsApi, type SessionArtifact } from "../../services/tauri/chat";
import { useHarvisTasks } from "../Creative/useHarvisTasks";
import HarvisMediaPreview from "./HarvisMediaPreview";
import type { LocalMediaKind } from "./mediaSource";
import Scheduler from "../Scheduler";
import { aggregateTasks, emptyTaskSnapshot, filterTasks, loadTaskSources, taskErrorMessage, type SessionActivity, type TaskCenterTarget, type TaskItem, type TaskSource, type TaskStatus } from "../../tasks/taskCenter";
import "./TaskCenter.css";
import { isCurrentMarketingSession, type MarketingSessionSnapshot } from "../../services/tauri/marketing";

export type { TaskCenterTarget, SessionActivity } from "../../tasks/taskCenter";
export type TaskCenterView = "overview" | "scheduler";

export interface TaskCenterProps {
  onNavigate: (target: TaskCenterTarget) => void;
  sessionActivity?: SessionActivity;
  refreshIntervalMs?: number;
  initialView?: TaskCenterView;
  focusedSchedulerTaskId?: string | null;
  schedulerFocusNonce?: number;
}

const statusLabels: Record<TaskStatus, string> = {
  queued: "排队中", running: "进行中", succeeded: "已完成", no_change: "无变化", partial: "部分完成", failed: "失败",
  cancelled: "已取消", paused: "已暂停", scheduled: "待调度", idle: "已完成", unknown: "未知",
};
const sourceLabels: Record<TaskSource, string> = { session: "会话", im: "IM", harvis: "Harvis", scheduler: "定时任务" };
const loadSourceLabels = { sessions: "会话 / IM", scheduler: "定时任务" };

type TaskCardTier = "running" | "attention" | "completed";

function taskCardTier(task: TaskItem): TaskCardTier {
  if (task.status === "running" || task.status === "queued") return "running";
  if (
    task.status === "failed" ||
    task.status === "partial" ||
    task.status === "paused" ||
    Boolean(task.error || task.queryError)
  ) {
    return "attention";
  }
  return "completed";
}

function SessionResults({ target, onNavigate }: { target: Extract<TaskCenterTarget, { type: "session" }>; onNavigate: TaskCenterProps["onNavigate"] }) {
  const [open, setOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<SessionArtifact[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const load = async () => {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const results = await artifactsApi.list(target.sessionId);
      if (mounted.current) setArtifacts(results);
    } catch (cause) {
      if (mounted.current) setError(taskErrorMessage(cause));
    } finally {
      if (mounted.current) setLoading(false);
    }
  };
  return <div className="task-center-session-results">
    <button type="button" className="task-center-command" aria-expanded={open} onClick={() => { setOpen(!open); if (!open) void load(); }}><FileOutput size={13} />会话成果</button>
    {open && <div className="task-center-artifacts">
      {loading && <span role="status">正在读取成果…</span>}
      {error && <div role="alert">成果读取失败：{error}<button type="button" className="task-center-icon" title="重试成果" aria-label="重试成果" onClick={() => void load()}><RefreshCw size={14} /></button></div>}
      {!loading && !error && artifacts?.length === 0 && <span>暂无已登记成果</span>}
      {artifacts?.map((artifact) => <button type="button" className="task-center-command" key={artifact.id} onClick={() => onNavigate({ ...target, view: "artifacts", artifactId: artifact.id })}><FileOutput size={13} />{artifact.name || "未命名成果"}</button>)}
    </div>}
  </div>;
}

function TaskRow({ task, onNavigate }: { task: TaskItem; onNavigate: TaskCenterProps["onNavigate"] }) {
  const Icon = task.source === "scheduler" ? CalendarClock : task.source === "session" || task.source === "im" ? MessageSquare : Image;
  const tier = taskCardTier(task);
  const hasProgress = task.status === "running" || task.status === "queued";
  const progress = typeof task.progress === "number" && Number.isFinite(task.progress) ? Math.max(0, Math.min(100, task.progress)) : undefined;
  return <article className={`task-center-row task-card-tier-${tier}`} data-tier={tier} aria-label={task.title}>
    <div className="task-card-surface portal-lit">
      <div className="task-center-row-heading">
        <div className="task-card-title-group">
          <span className={`task-center-row-icon is-${tier}`} aria-hidden="true">
            {tier === "running" ? <LoaderCircle size={15} className="task-center-spinning" /> : tier === "attention" ? <CircleAlert size={15} /> : <Icon size={15} />}
          </span>
          <h2>{task.title}</h2>
        </div>
        <span className={`task-center-state task-center-state-${task.status} is-tier-${tier}`} title={task.rawStatus}>
          {tier === "running" && <span className="task-state-dot is-running" aria-hidden="true" />}
          {tier === "attention" && <span className="task-state-dot is-attention" aria-hidden="true" />}
          {tier === "completed" && (task.status === "succeeded" || task.status === "idle") && <CheckCircle2 size={12} aria-hidden="true" />}
          {statusLabels[task.status]}
        </span>
      </div>
      <div className="task-center-meta">
        <span className="task-source-pill">{task.sourceLabel}</span>
        {task.updatedAt > 0 && <time dateTime={new Date(task.updatedAt).toISOString()}>{new Date(task.updatedAt).toLocaleString()}</time>}
        {task.adopted && <span>已采用{task.rating ? ` · ${task.rating} 星` : ""}</span>}
      </div>
      {task.detail && <p className="task-center-detail">{task.detail}</p>}
      {hasProgress && progress !== undefined && <div className="task-center-progress"><progress max={100} value={progress > 0 ? progress : undefined} aria-label="任务进度" /><span>{progress > 0 ? `${Math.round(progress)}%` : "进度待更新"}</span></div>}
      {task.queryError && <p className="task-center-query-error">查询暂不可用：{task.queryError}</p>}
      {task.error && <details className="task-center-error"><summary>错误详情</summary><p>{task.error}</p></details>}
      <div className="task-center-row-actions">
        <button type="button" className="task-center-command" onClick={() => onNavigate(task.target)}><ArrowUpRight size={13} />打开来源</button>
        {task.error && <button type="button" className="task-center-command is-danger" onClick={() => onNavigate({ ...task.target, view: "error" })}><CircleAlert size={13} />查看错误</button>}
        {task.results.map((result, index) => <button type="button" key={index} className="task-center-command" onClick={() => onNavigate(result.target)}><FileOutput size={13} />{result.label}</button>)}
        {task.target.type === "session" && <SessionResults target={task.target} onNavigate={onNavigate} />}
      </div>
    </div>
  </article>;
}

export default function TaskCenter({
  onNavigate,
  sessionActivity,
  refreshIntervalMs = 8_000,
  initialView = "overview",
  focusedSchedulerTaskId = null,
  schedulerFocusNonce = 0,
}: TaskCenterProps) {
  const [activeView, setActiveView] = useState<TaskCenterView>(initialView);
  const [snapshot, setSnapshot] = useState(emptyTaskSnapshot);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<TaskStatus | "all">("all");
  const [source, setSource] = useState<TaskSource | "all">("all");
  const [search, setSearch] = useState("");
  const [mediaTarget, setMediaTarget] = useState<{ taskId: string; kind: LocalMediaKind; session: MarketingSessionSnapshot } | null>(null);
  const { tasks: harvis, refresh: refreshHarvis, session: harvisSession } = useHarvisTasks(undefined, refreshIntervalMs > 0, refreshIntervalMs);
  const current = useRef(snapshot);
  const mounted = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (schedulerFocusNonce > 0 || focusedSchedulerTaskId) {
      setActiveView("scheduler");
    }
  }, [focusedSchedulerTaskId, schedulerFocusNonce]);

  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    setLoading(true);
    const request = loadTaskSources(current.current).then((next) => {
      if (!mounted.current) return;
      current.current = next;
      setSnapshot(next);
    }).finally(() => {
      inFlight.current = null;
      if (mounted.current) setLoading(false);
    });
    inFlight.current = request;
    return request;
  }, []);
  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      await refresh();
      if (!disposed && refreshIntervalMs > 0) timer = setTimeout(() => void poll(), refreshIntervalMs);
    };
    void poll();
    return () => { disposed = true; mounted.current = false; clearTimeout(timer); };
  }, [refresh, refreshIntervalMs]);
  const tasks = useMemo(() => aggregateTasks({ ...snapshot, harvis }, sessionActivity), [snapshot, harvis, sessionActivity]);
  const visible = useMemo(() => filterTasks(tasks, { status, source, search }), [tasks, status, source, search]);
  const runningCount = useMemo(() => tasks.filter((item) => taskCardTier(item) === "running").length, [tasks]);
  const attentionCount = useMemo(() => tasks.filter((item) => taskCardTier(item) === "attention").length, [tasks]);
  const navigate = useCallback((target: TaskCenterTarget) => {
    if (target.type === "harvis" && (target.kind === "video" || target.kind === "tts")) {
      setMediaTarget({ taskId: target.taskId, kind: target.kind, session: harvisSession });
    } else onNavigate(target);
  }, [onNavigate, harvisSession.userId, harvisSession.generation]);
  const closeMedia = useCallback(() => setMediaTarget(null), []);

  return <section className="task-center-page" aria-label="任务中心">
    <header className="task-center-header">
      <div className="task-center-header-left">
        <h1>任务中心</h1>
        <div className="task-center-view-tabs" role="tablist" aria-label="任务中心视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "overview"}
            className={`task-center-view-tab${activeView === "overview" ? " is-active" : ""}`}
            onClick={() => setActiveView("overview")}
          >
            <LayoutGrid size={14} aria-hidden="true" />
            <span>任务总览</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "scheduler"}
            className={`task-center-view-tab${activeView === "scheduler" ? " is-active" : ""}`}
            onClick={() => setActiveView("scheduler")}
          >
            <CalendarClock size={14} aria-hidden="true" />
            <span>定时任务</span>
            {snapshot.scheduled.length > 0 && <span className="task-center-tab-badge">{snapshot.scheduled.length}</span>}
          </button>
        </div>
        {activeView === "overview" && (
          <div className="task-center-summary-pills" role="status">
            <span className="task-center-count">{visible.length} / {tasks.length} 项{loading ? " · 更新中" : ""}</span>
            {runningCount > 0 && <span className="task-summary-pill is-running">{runningCount} 执行中</span>}
            {attentionCount > 0 && <span className="task-summary-pill is-attention">{attentionCount} 需注意</span>}
          </div>
        )}
      </div>
      {activeView === "overview" && (
        <button type="button" className="task-center-icon" title="刷新任务" aria-label="刷新任务" disabled={loading} onClick={() => { void refresh(); void refreshHarvis(); }}><RefreshCw size={16} className={loading ? "task-center-spinning" : ""} /></button>
      )}
    </header>

    {activeView === "scheduler" ? (
      <div className="task-center-scheduler-host">
        <Scheduler embedded hidePageHeader focusedTaskId={focusedSchedulerTaskId} />
      </div>
    ) : (
      <>
        <div className="task-center-toolbar">
          <label className="task-center-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label="搜索任务" placeholder="搜索任务" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <select aria-label="任务状态" value={status} onChange={(event) => setStatus(event.target.value as TaskStatus | "all")}><option value="all">全部状态</option>{Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>
          <select aria-label="任务来源" value={source} onChange={(event) => setSource(event.target.value as TaskSource | "all")}><option value="all">全部来源</option>{Object.entries(sourceLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select>
        </div>
        {snapshot.errors.map((error) => <div className="task-center-load-error" role="alert" key={error.source}><CircleAlert size={15} /><span>{loadSourceLabels[error.source]}读取失败：{error.message}</span></div>)}
        <div className="task-center-list" aria-busy={loading}>
          {visible.map((task) => <TaskRow key={task.id} task={task} onNavigate={navigate} />)}
          {!visible.length && <div className="task-center-empty">{loading ? <><LoaderCircle size={16} className="task-center-spinning" />正在读取任务…</> : search || status !== "all" || source !== "all" ? "没有匹配的任务" : "暂无任务"}</div>}
        </div>
      </>
    )}
    {mediaTarget && isCurrentMarketingSession(mediaTarget.session) && <HarvisMediaPreview key={`${mediaTarget.kind}:${mediaTarget.taskId}`} task={harvis.find((task) => task.taskId === mediaTarget.taskId && task.kind === mediaTarget.kind)} kind={mediaTarget.kind} onClose={closeMedia} />}
  </section>;
}
