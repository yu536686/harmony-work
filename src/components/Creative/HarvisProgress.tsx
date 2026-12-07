import type { WindowsHarvisTask } from "../../services/tauri/creative";
import "./HarvisProgress.css";

export const harvisPhaseLabel: Record<WindowsHarvisTask["phase"], string> = {
  queued: "排队中",
  submitting: "正在提交",
  generating: "生成中",
  saving: "正在保存",
  awaiting_save: "已生成，待保存",
  completed: "已完成",
  failed: "生成失败",
  unknown: "接单状态待确认",
};

export default function HarvisProgress({ phase, progress }: {
  phase: WindowsHarvisTask["phase"];
  progress: number | null | undefined;
}) {
  if (phase === "failed" || phase === "unknown") return null;
  const value = phase === "completed" || phase === "awaiting_save" ? 100 :
    phase === "generating" && typeof progress === "number" && Number.isFinite(progress)
      ? Math.max(0, Math.min(99, Math.round(progress))) : undefined;
  const isAnimating = phase === "queued" || phase === "submitting" || phase === "generating" || phase === "saving";
  const barClass = value === undefined
    ? "harvis-progress-unknown"
    : isAnimating
      ? "harvis-progress-value harvis-progress-active"
      : "harvis-progress-value";
  return (
    <div className={`harvis-progress${isAnimating ? " is-animating" : ""}`}>
      <div className="harvis-progress-label">
        <span className="harvis-progress-phase">
          {isAnimating && <span className="harvis-progress-pulse" aria-hidden="true" />}
          {harvisPhaseLabel[phase]}
        </span>
        {value !== undefined && <span className="harvis-progress-percent">{value}%</span>}
      </div>
      <div
        className="harvis-progress-track"
        role="progressbar"
        aria-label={harvisPhaseLabel[phase]}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
      >
        <span
          className={barClass}
          style={value === undefined ? undefined : { width: `${value}%` }}
        />
      </div>
    </div>
  );
}
