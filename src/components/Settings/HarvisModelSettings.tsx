import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  captureMarketingSession,
  readRememberedMarketingUser,
  subscribeMarketingSession,
} from "../../services/tauri/marketing";

const MODEL_LABELS = { image: "生图", video: "视频", music: "音乐" } as const;
type ModelKind = keyof typeof MODEL_LABELS;
type ModelSelection = { kind: ModelKind; model: string };
type ModelLoad = { status: "loading" | "ready" } | { status: "error"; message: string };

interface AccountOptions {
  userId: string;
  models: Array<{ id: string; label?: string; kind: string }>;
  selections: Record<ModelKind, string>;
}

function activeAccountKey() {
  if (readRememberedMarketingUser()?.approvalStatus !== "active") return null;
  const { userId, generation } = captureMarketingSession();
  return userId ? `${generation}:${userId}` : null;
}

function errorMessage(error: unknown, fallback: string) {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return message.trim() || fallback;
}

export default function HarvisModelSettings({ visible }: { visible: boolean }) {
  const accountKey = useSyncExternalStore(subscribeMarketingSession, activeAccountKey);
  const heading = useId();
  return (
    <section className="form-group" aria-labelledby={heading}>
      <h3 id={heading} className="label">Harvis 创作模型</h3>
      {accountKey ? (
        <HarvisModelFields key={accountKey} accountKey={accountKey} visible={visible} />
      ) : (
        <p className="field-hint">登录已激活的 Harmony 账号后可选择创作模型。</p>
      )}
    </section>
  );
}

function HarvisModelFields({ accountKey, visible }: { accountKey: string; visible: boolean }) {
  const id = useId();
  const [options, setOptions] = useState<AccountOptions | null>(null);
  const [load, setLoad] = useState<ModelLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<(ModelSelection & { message: string }) | null>(null);
  const pendingSave = useRef(false);

  useEffect(() => {
    if (!visible || pendingSave.current || activeAccountKey() !== accountKey) return;
    const { userId } = captureMarketingSession();
    let cancelled = false;
    const isCurrent = () => !cancelled && activeAccountKey() === accountKey;

    setLoad({ status: "loading" });
    setSaveError(null);
    void (async () => {
      try {
        const result = await invoke<AccountOptions>("harvis_account_options");
        if (!isCurrent()) return;
        if (result.userId !== userId) throw new Error("Harmony 账号已变更，请重新登录后重试。");
        setOptions(result);
        setLoad({ status: "ready" });
      } catch (error) {
        if (!isCurrent()) return;
        setLoad({ status: "error", message: errorMessage(error, "暂时无法获取 Harvis 模型，请稍后重试。") });
      }
    })();
    return () => { cancelled = true; };
  }, [accountKey, attempt, visible]);

  async function save({ kind, model }: ModelSelection) {
    if (!visible || load.status !== "ready" || !options || pendingSave.current || activeAccountKey() !== accountKey) return;
    if (model === options.selections[kind] || (model && !options.models.some((item) => item.kind === kind && item.id === model))) return;

    pendingSave.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await invoke("harvis_set_model", { kind, model });
      if (activeAccountKey() === accountKey) {
        setOptions((current) => current && { ...current, selections: { ...current.selections, [kind]: model } });
      }
    } catch (error) {
      if (activeAccountKey() === accountKey) {
        setSaveError({ kind, model, message: errorMessage(error, "暂时无法保存 Harvis 模型，请稍后重试。") });
      }
    } finally {
      pendingSave.current = false;
      if (activeAccountKey() === accountKey) setSaving(false);
    }
  }

  const disabled = load.status !== "ready" || saving;
  const failure = load.status === "error" ? load : saveError;
  return (
    <>
      {Object.entries(MODEL_LABELS).map(([key, label]) => {
        const kind = key as ModelKind;
        const models = options?.models.filter((item) => item.kind === kind) ?? [];
        const model = options?.selections[kind] ?? "";
        const unavailable = load.status === "ready" && !model && models.length === 0;
        return (
          <div key={kind} style={{ marginTop: 8 }}>
            <label htmlFor={`${id}-${kind}`} className="label" style={{ fontSize: 13 }}>{label}</label>
            <select
              id={`${id}-${kind}`}
              className="input"
              value={model}
              disabled={disabled || unavailable}
              onChange={(event) => { void save({ kind, model: event.target.value }); }}
            >
              <option value="">{unavailable ? "暂无可用模型" : "自动选择模型"}</option>
              {model && !models.some((item) => item.id === model) && (
                <option value={model} disabled>{model}（已保存）</option>
              )}
              {models.map((item) => <option key={item.id} value={item.id}>{item.label || item.id}</option>)}
            </select>
          </div>
        );
      })}
      {load.status === "loading" && <p className="field-hint" role="status">正在获取 Harvis 模型…</p>}
      {saving && <p className="field-hint" role="status">正在保存 Harvis 模型…</p>}
      {failure && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          <p className="field-hint" role="alert">{failure.message}</p>
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => {
              if (load.status === "error") setAttempt((previous) => previous + 1);
              else if (saveError) void save(saveError);
            }}
          >
            重试
          </button>
        </div>
      )}
    </>
  );
}
