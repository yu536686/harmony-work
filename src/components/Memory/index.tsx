import { useEffect, useState, useCallback, useMemo, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { Brain, Check, Edit3, Lock, RefreshCw, Search, Sparkles, Trash2, Users, X } from "lucide-react";
import { RootState, memoryActions } from "../../store";
import { memoryApi, schedulerApi, ScheduledTask, type Memory as MemoryItem, type MemoryHealth, type MemoryVisibility } from "../../services/tauri";
import { MEMORY_CONSOLIDATION_TASK_NAME, type MemoryConsolidationOutcome } from "../../services/tauri/config";
import ConfirmDialog from "../ConfirmDialog";
import "./Memory.css";

const KIND_OPTIONS: Array<{ value: string; labelKey: string }> = [
  { value: "preference", labelKey: "memory.kindPreference" },
  { value: "fact", labelKey: "memory.kindFact" },
  { value: "decision", labelKey: "memory.kindDecision" },
  { value: "error_learned", labelKey: "memory.kindErrorLearned" },
  { value: "open_item", labelKey: "memory.kindOpenItem" },
];

const KIND_LABELS: Record<string, string> = {
  fact: "memory.kindFact",
  decision: "memory.kindDecision",
  preference: "memory.kindPreference",
  error_learned: "memory.kindErrorLearned",
  open_item: "memory.kindOpenItem",
};

function formatTs(iso?: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

export interface MemoryProps {
  embedded?: boolean;
  hidePageHeader?: boolean;
}

export default function Memory({ embedded = false, hidePageHeader = false }: MemoryProps = {}) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { memories } = useSelector((s: RootState) => s.memory);

  const [health, setHealth] = useState<MemoryHealth | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [visibilityFilter, setVisibilityFilter] = useState<"all" | MemoryVisibility>("all");

  const [newContent, setNewContent] = useState("");
  const [newCategory, setNewCategory] = useState("general");
  const [newKind, setNewKind] = useState("preference");
  const [newVisibility, setNewVisibility] = useState<MemoryVisibility>("private");
  const [adding, setAdding] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editCategory, setEditCategory] = useState("general");
  const [editKind, setEditKind] = useState("fact");
  const [editVisibility, setEditVisibility] = useState<MemoryVisibility>("private");
  const [savingEdit, setSavingEdit] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [rebuilding, setRebuilding] = useState(false);
  const [cleaningPolluted, setCleaningPolluted] = useState(false);
  const [dreamTask, setDreamTask] = useState<ScheduledTask | null>(null);
  const [consolidating, setConsolidating] = useState(false);
  const manualDreamRun = useRef(false);

  const loadMemories = useCallback(async () => {
    try {
      const res = await memoryApi.list();
      dispatch(memoryActions.setMemories(res.memories));
      setHealth(res.health ?? null);
    } catch (e) {
      setError(t("memory.failedLoad", { error: String(e) }));
    }
  }, [dispatch, t]);

  const loadDreamStatus = useCallback(async () => {
    try {
      const { tasks } = await schedulerApi.list();
      const found = tasks.find((task) => task.name === MEMORY_CONSOLIDATION_TASK_NAME) ?? null;
      setDreamTask(found);
      if (!manualDreamRun.current) setConsolidating(found?.last_run_status === "running");
    } catch {
      setDreamTask(null);
    }
  }, []);

  const showConsolidationOutcome = useCallback((outcome: MemoryConsolidationOutcome) => {
    setError(null);
    setNotice(null);
    if (outcome.status === "running") {
      setNotice(t("memory.dreamAlreadyRunning"));
    } else if (outcome.status === "no_change") {
      setNotice(t("memory.dreamNoChangeDetail"));
    } else if (outcome.status === "failed") {
      setError(t("memory.dreamFailed", { error: outcome.error || t("memory.dreamUnknownError") }));
    } else if (outcome.memory_changes) {
      setNotice(t("memory.dreamChanges", { ...outcome.memory_changes }));
    }
  }, [t]);

  useEffect(() => {
    void loadMemories();
    void loadDreamStatus();
  }, [loadMemories, loadDreamStatus]);

  // Listen for live Memory Consolidation completion events and auto-refresh list
  useEffect(() => {
    if (!dreamTask?.id) return;
    let active = true;
    const unlistenPromise = listen<MemoryConsolidationOutcome>(
      `task_status_${dreamTask.id}`,
      (event) => {
        if (!active || manualDreamRun.current) return;
        const status = event.payload?.status;
        if (status === "running") {
          setConsolidating(true);
          setError(null);
          setNotice(null);
        } else {
          setConsolidating(false);
          void loadMemories();
          void loadDreamStatus();
          showConsolidationOutcome(event.payload);
        }
      },
    );
    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, [dreamTask?.id, loadMemories, loadDreamStatus, showConsolidationOutcome]);

  const filteredMemories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return memories.filter((m) => {
      if (kindFilter !== "all" && (m.kind ?? "fact") !== kindFilter) return false;
      const vis = m.visibility ?? "private";
      if (visibilityFilter !== "all" && vis !== visibilityFilter) return false;
      if (!q) return true;
      return (
        m.content.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q) ||
        (m.kind ?? "").toLowerCase().includes(q)
      );
    });
  }, [memories, searchQuery, kindFilter, visibilityFilter]);

  const handleAdd = async () => {
    if (!newContent.trim()) return;
    setAdding(true);
    setError(null);
    setNotice(null);
    try {
      const memory = await memoryApi.add(
        newContent.trim(),
        newCategory.trim() || "general",
        0.85,
        newKind,
        newVisibility,
      );
      dispatch(memoryActions.addMemory(memory));
      setNewContent("");
      setShowAdd(false);
      void loadMemories();
    } catch (e) {
      setError(t("memory.failedAdd", { error: String(e) }));
    } finally {
      setAdding(false);
    }
  };

  const beginEdit = (m: MemoryItem) => {
    setEditingId(m.id);
    setEditContent(m.content);
    setEditCategory(m.category);
    setEditKind(m.kind ?? "fact");
    setEditVisibility(m.visibility ?? "private");
    setError(null);
  };

  const handleSaveEdit = async () => {
    if (!editingId || !editContent.trim()) return;
    setSavingEdit(true);
    setError(null);
    try {
      const updated = await memoryApi.update(editingId, {
        content: editContent.trim(),
        category: editCategory.trim() || "general",
        kind: editKind,
        visibility: editVisibility,
      });
      dispatch(memoryActions.updateMemory(updated));
      setEditingId(null);
      void loadMemories();
    } catch (e) {
      setError(`更新记忆失败：${String(e)}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleVisibility = async (m: MemoryItem) => {
    const nextVis: MemoryVisibility = (m.visibility ?? "private") === "work_shared" ? "private" : "work_shared";
    try {
      const updated = await memoryApi.update(m.id, { visibility: nextVis });
      dispatch(memoryActions.updateMemory(updated));
      void loadMemories();
    } catch (e) {
      setError(`切换可见范围失败：${String(e)}`);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await memoryApi.delete(id);
      dispatch(memoryActions.removeMemory(id));
      void loadMemories();
    } catch (e) {
      setError(t("memory.failedDelete", { error: String(e) }));
    }
  };

  const handleClearConfirmed = async () => {
    setClearing(true);
    try {
      await memoryApi.clear();
      dispatch(memoryActions.setMemories([]));
      void loadMemories();
    } catch (e) {
      setError(t("memory.failedClear", { error: String(e) }));
    } finally {
      setClearing(false);
      setConfirmClearOpen(false);
    }
  };

  const handleRebuildEmbeddings = async () => {
    setRebuilding(true);
    setError(null);
    setNotice(null);
    try {
      const res = await memoryApi.rebuildEmbeddings();
      await loadMemories();
      if (res.failed > 0) {
        setNotice(`向量索引更新完成：成功 ${res.indexed} 条，失败 ${res.failed} 条。`);
      } else if (res.total_missing === 0) {
        setNotice("所有记忆均已完成向量索引。");
      } else {
        setNotice(`已成功为 ${res.indexed} 条记忆建立语义向量索引。`);
      }
    } catch (e) {
      setError(`重建向量索引失败：${String(e)}`);
    } finally {
      setRebuilding(false);
    }
  };

  const handleCleanupPolluted = async () => {
    setCleaningPolluted(true);
    setError(null);
    setNotice(null);
    try {
      const res = await memoryApi.cleanupPolluted();
      await loadMemories();
      setNotice(`已清理 ${res.removed} 条历史系统巡检误存记忆。`);
    } catch (e) {
      setError(`清理旧记忆失败：${String(e)}`);
    } finally {
      setCleaningPolluted(false);
    }
  };

  const handleRunDream = async () => {
    if (manualDreamRun.current) return;
    manualDreamRun.current = true;
    setConsolidating(true);
    setNotice(null);
    setError(null);
    let waitForExistingRun = false;
    try {
      const outcome = await memoryApi.runConsolidationNow();
      showConsolidationOutcome(outcome);
      waitForExistingRun = outcome.status === "running";
      if (!waitForExistingRun) await loadMemories();
    } catch (e) {
      setError(t("memory.dreamFailed", { error: String(e) }));
    } finally {
      manualDreamRun.current = false;
      setConsolidating(false);
      if (waitForExistingRun) await loadMemories();
      await loadDreamStatus();
    }
  };

  const embeddedReady = health ? health.embedded >= health.total && health.total > 0 : false;
  const missingEmbeddings = health ? Math.max(0, health.total - health.embedded) : 0;

  return (
    <div className={embedded ? "memory-embedded" : "page"}>
      {!hidePageHeader ? (
        <div className="page-header">
          <h1 className="page-title">{t("memory.title")}</h1>
          <div className="page-header-actions">
            {memories.length > 0 && (
              <button
                type="button"
                className="btn-header btn-header-danger"
                onClick={() => setConfirmClearOpen(true)}
              >
                {t("memory.clearAll")}
              </button>
            )}
            <button
              type="button"
              className="btn-header btn-header-primary"
              onClick={() => setShowAdd(!showAdd)}
            >
              {t("memory.addMemory")}
            </button>
          </div>
        </div>
      ) : (
        <div className="memory-embedded-actions" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginBottom: 14 }}>
          {memories.length > 0 && (
            <button
              type="button"
              className="btn-header btn-header-danger"
              onClick={() => setConfirmClearOpen(true)}
            >
              {t("memory.clearAll")}
            </button>
          )}
          <button
            type="button"
            className="btn-header btn-header-primary"
            onClick={() => setShowAdd(!showAdd)}
          >
            {t("memory.addMemory")}
          </button>
        </div>
      )}

      <div className={embedded ? "memory-embedded-body" : "page-body"}>
        <div className="memory-overview-grid">
          <div className="memory-overview-card">
            <div className="memory-overview-head">
              <span className="memory-overview-title">
                <Brain size={15} />
                记忆索引与分层状态
              </span>
              {health && health.embedding_model && (
                <button
                  type="button"
                  className="memory-icon-action"
                  onClick={handleRebuildEmbeddings}
                  disabled={rebuilding}
                  title="为未建向量的记忆补建语义向量索引"
                >
                  <RefreshCw size={12} className={rebuilding ? "spin" : ""} />
                  {rebuilding ? "索引中…" : missingEmbeddings > 0 ? `补建向量 (${missingEmbeddings})` : "刷新索引"}
                </button>
              )}
            </div>
            <div className="memory-metrics-row">
              <span className="memory-metric-pill memory-metric-pill--violet">
                共 {health?.total ?? memories.length} 条记忆
              </span>
              <span className="memory-metric-pill">
                <Lock size={11} /> 仅私密 {health?.private_count ?? memories.filter((m) => (m.visibility ?? "private") !== "work_shared").length}
              </span>
              <span className="memory-metric-pill memory-metric-pill--ok">
                <Users size={11} /> 群聊工作共享 {health?.work_shared ?? memories.filter((m) => m.visibility === "work_shared").length}
              </span>
            </div>
            <div className="memory-metrics-row">
              {health?.embedding_model ? (
                <span className={`memory-metric-pill ${embeddedReady ? "memory-metric-pill--ok" : "memory-metric-pill--warn"}`}>
                  语义向量：{health.embedded}/{health.total} · {health.embedding_model}
                </span>
              ) : (
                <span className="memory-metric-pill memory-metric-pill--warn">
                  未选择 Embedding 模型（当前使用多词关键词检索）
                </span>
              )}
            </div>
          </div>

          <div className="memory-overview-card memory-overview-card--dream">
            <div className="memory-overview-head">
              <span className="memory-overview-title">
                <Sparkles size={15} />
                自动记忆整理（Dream）
              </span>
              <button
                type="button"
                className="btn-header btn-header-primary"
                onClick={handleRunDream}
                disabled={consolidating}
              >
                {consolidating ? t("memory.dreamRunning") : t("memory.dreamRunNow")}
              </button>
            </div>
            <p style={{ fontSize: 12.5, color: "var(--text-secondary)", margin: 0, lineHeight: 1.5 }}>
              长对话结束后自动轻量沉淀，并按本地时间每日 04:00 定期整理；支持主对话自动召回与企微群聊分身工作记忆隔离。
            </p>
            <div className="memory-metrics-row">
              <span>定时：{dreamTask?.cron_expression ?? "0 4 * * *"}（本地时间）</span>
              <span>上次：{formatTs(dreamTask?.last_run_at)}</span>
              <span>累计：{dreamTask?.run_count ?? 0} 次</span>
              {dreamTask?.last_run_status && (
                <span>
                  {t("memory.dreamLastStatus")}：{t(`memory.dreamStatus.${dreamTask.last_run_status}`, { defaultValue: dreamTask.last_run_status })}
                </span>
              )}
            </div>
          </div>
        </div>

        {health && health.polluted_heartbeat_count > 0 && (
          <div className="memory-polluted-banner">
            <span>
              检测到 {health.polluted_heartbeat_count} 条由旧版后台巡检自动写入的系统记忆，建议清理以免干扰小亨记忆。
            </span>
            <button
              type="button"
              className="memory-icon-action"
              onClick={handleCleanupPolluted}
              disabled={cleaningPolluted}
            >
              {cleaningPolluted ? "清理中…" : "一键清理"}
            </button>
          </div>
        )}

        {notice && (
          <div role="status" className="memory-notice">
            <span>{notice}</span>
            <button type="button" className="memory-icon-action" onClick={() => setNotice(null)} aria-label={t("common.close")}><X size={14} aria-hidden="true" /></button>
          </div>
        )}

        {error && (
          <div role="alert"
            style={{
              padding: "8px 14px",
              background: "rgba(220,53,69,0.14)",
              borderLeft: "3px solid #dc3545",
              color: "#e11d48",
              borderRadius: 8,
              fontSize: "0.85rem",
              marginBottom: 12,
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>{error}</span>
            <button onClick={() => setError(null)} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer" }}>✕</button>
          </div>
        )}

        {showAdd && (
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="form-group">
              <label className="label">{t("memory.content")}</label>
              <textarea
                className="input"
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder={t("memory.contentPlaceholder")}
                rows={3}
              />
            </div>
            <div className="memory-form-grid">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="label">记忆类型</label>
                <select className="input" value={newKind} onChange={(e) => setNewKind(e.target.value)}>
                  {KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{t(opt.labelKey)}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="label">{t("memory.category")}</label>
                <input
                  className="input"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  placeholder={t("memory.categoryPlaceholder")}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="label">可见范围</label>
                <select
                  className="input"
                  value={newVisibility}
                  onChange={(e) => setNewVisibility(e.target.value as MemoryVisibility)}
                >
                  <option value="private">仅本人私密（桌面/私聊）</option>
                  <option value="work_shared">工作共享（允许企微群聊分身使用）</option>
                </select>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn btn-secondary" onClick={() => setShowAdd(false)}>
                {t("common.cancel")}
              </button>
              <button className="btn btn-primary" onClick={handleAdd} disabled={adding || !newContent.trim()}>
                {adding ? t("common.saving") : t("common.save")}
              </button>
            </div>
          </div>
        )}

        <div className="memory-toolbar">
          <div className="memory-search-wrap">
            <Search size={14} className="memory-search-icon" />
            <input
              type="text"
              className="memory-search-input"
              placeholder="搜索记忆内容或分类…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
          <div className="memory-filter-pills">
            <button
              type="button"
              className={`memory-filter-pill ${kindFilter === "all" ? "active" : ""}`}
              onClick={() => setKindFilter("all")}
            >
              全部
            </button>
            {KIND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`memory-filter-pill ${kindFilter === opt.value ? "active" : ""}`}
                onClick={() => setKindFilter(opt.value)}
              >
                {t(opt.labelKey)}
              </button>
            ))}
          </div>
          <div className="memory-filter-pills">
            <button
              type="button"
              className={`memory-filter-pill ${visibilityFilter === "all" ? "active" : ""}`}
              onClick={() => setVisibilityFilter("all")}
            >
              全范围
            </button>
            <button
              type="button"
              className={`memory-filter-pill ${visibilityFilter === "private" ? "active" : ""}`}
              onClick={() => setVisibilityFilter("private")}
            >
              仅私密
            </button>
            <button
              type="button"
              className={`memory-filter-pill ${visibilityFilter === "work_shared" ? "active" : ""}`}
              onClick={() => setVisibilityFilter("work_shared")}
            >
              群聊共享
            </button>
          </div>
        </div>

        {filteredMemories.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">💡</div>
            <div className="empty-state-title">
              {memories.length === 0 ? t("memory.noMemories") : "没有匹配的记忆"}
            </div>
            <div className="empty-state-desc">
              {memories.length === 0 ? t("memory.noMemoriesDesc") : "尝试清除搜索词或切换筛选条件。"}
            </div>
          </div>
        ) : (
          <div className="memory-list">
            {filteredMemories.map((m) => {
              const kindKey = KIND_LABELS[m.kind ?? "fact"] ?? "memory.kindFact";
              const isShared = m.visibility === "work_shared";
              const isEditing = editingId === m.id;
              return (
                <div key={m.id} className="memory-item-card">
                  {isEditing ? (
                    <div>
                      <textarea
                        className="input"
                        rows={3}
                        value={editContent}
                        onChange={(e) => setEditContent(e.target.value)}
                        style={{ marginBottom: 10 }}
                      />
                      <div className="memory-form-grid">
                        <select className="input" value={editKind} onChange={(e) => setEditKind(e.target.value)}>
                          {KIND_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{t(opt.labelKey)}</option>
                          ))}
                        </select>
                        <input
                          className="input"
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          placeholder={t("memory.categoryPlaceholder")}
                        />
                        <select
                          className="input"
                          value={editVisibility}
                          onChange={(e) => setEditVisibility(e.target.value as MemoryVisibility)}
                        >
                          <option value="private">仅本人私密</option>
                          <option value="work_shared">群聊工作共享</option>
                        </select>
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                        <button type="button" className="memory-icon-action" onClick={() => setEditingId(null)}>
                          <X size={13} /> 取消
                        </button>
                        <button
                          type="button"
                          className="btn-header btn-header-primary"
                          onClick={handleSaveEdit}
                          disabled={savingEdit || !editContent.trim()}
                        >
                          <Check size={13} /> {savingEdit ? "保存中…" : "保存"}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="memory-item-body">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p className="memory-item-content">{m.content}</p>
                        <div className="memory-item-meta">
                          <span className="badge" style={{ background: "rgba(139,92,246,0.14)", color: "#7c3aed" }}>
                            {t(kindKey)}
                          </span>
                          <span className="badge badge-info">{m.category}</span>
                          <button
                            type="button"
                            className={`memory-visibility-toggle ${isShared ? "is-shared" : ""}`}
                            onClick={() => handleToggleVisibility(m)}
                            title={isShared ? "点击切换为仅本人私密（群聊分身不可见）" : "点击设为工作共享（允许企微群聊分身使用）"}
                          >
                            {isShared ? <Users size={11} /> : <Lock size={11} />}
                            {isShared ? "工作共享" : "仅私密"}
                          </button>
                          <span
                            style={{ fontSize: 11.5, color: "var(--text-muted)", display: "inline-flex", alignItems: "center", gap: 4 }}
                            title={m.has_embedding ? "已建立语义向量索引" : "待建立语义向量索引"}
                          >
                            <span className={`memory-embed-dot ${m.has_embedding ? "is-ready" : ""}`} />
                            {m.has_embedding ? "已向量化" : "待向量化"}
                          </span>
                          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {t("memory.confidence", { value: Math.round(m.confidence * 100) })}
                          </span>
                          <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                            {t("memory.updated")}: {new Date(m.updated_at).toLocaleDateString()}
                          </span>
                          {m.last_seen_at && (
                            <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                              {t("memory.lastSeen")}: {formatTs(m.last_seen_at)}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="memory-item-actions">
                        <button type="button" className="memory-icon-action" onClick={() => beginEdit(m)} title="编辑记忆">
                          <Edit3 size={13} />
                        </button>
                        <button
                          type="button"
                          className="memory-icon-action memory-icon-action--danger"
                          onClick={() => handleDelete(m.id)}
                          title={t("common.delete")}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmClearOpen}
        title={t("memory.clearAll")}
        message={t("memory.confirmClear")}
        confirmLabel={t("memory.clearAll")}
        variant="danger"
        loading={clearing}
        onConfirm={handleClearConfirmed}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
