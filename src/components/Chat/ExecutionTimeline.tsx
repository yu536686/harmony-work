import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleStop,
  CircleX,
  LoaderCircle,
  ShieldAlert,
} from "lucide-react";
import { isTurnTerminal } from "./execution/reducer";
import { deriveFallbackPlan, formatHumanStep } from "./execution/presentation";
import type {
  ExecutionPlanItem,
  ExecutionStep,
  StepState,
  TurnExecutionModel,
} from "./execution/types";
import "./ConversationExperience.css";

interface ExecutionTimelineProps {
  model: TurnExecutionModel;
  onToggleStep: (stepId: string) => void;
}

function stateLabel(state: StepState): string {
  switch (state) {
    case "running":
      return "执行中";
    case "awaiting_approval":
      return "等待批准";
    case "completed":
      return "已完成";
    case "failed":
      return "执行失败";
    case "cancelled":
      return "已取消";
    case "pending":
    default:
      return "待处理";
  }
}

function StatusIcon({ state }: { state: StepState }) {
  const label = stateLabel(state);
  const props = {
    size: 15,
    strokeWidth: 2,
    "aria-label": label,
    role: "img",
  } as const;

  switch (state) {
    case "running":
      return <LoaderCircle {...props} className="execution-status-icon is-running" />;
    case "awaiting_approval":
      return <ShieldAlert {...props} className="execution-status-icon is-waiting" />;
    case "completed":
      return <CircleCheck {...props} className="execution-status-icon is-completed" />;
    case "failed":
      return <CircleX {...props} className="execution-status-icon is-failed" />;
    case "cancelled":
      return <CircleStop {...props} className="execution-status-icon is-cancelled" />;
    case "pending":
    default:
      return <Circle {...props} strokeWidth={1.6} className="execution-status-icon is-pending" />;
  }
}

function PlanStatusIcon({ status }: { status: ExecutionPlanItem["status"] }) {
  if (status === "in_progress") {
    return (
      <span className="execution-plan-dotgrid" role="img" aria-label="执行中">
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  return <StatusIcon state={planState(status)} />;
}

function planState(status: ExecutionPlanItem["status"]): StepState {
  switch (status) {
    case "in_progress":
      return "running";
    case "completed":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "pending":
    default:
      return "pending";
  }
}

function formatInput(input: unknown): string {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return input == null ? "" : String(input);
  const record = input as Record<string, unknown>;
  const target =
    record["arguments"] && typeof record["arguments"] === "object" && !Array.isArray(record["arguments"])
      ? (record["arguments"] as Record<string, unknown>)
      : record;
  for (const key of ["command", "path", "query", "url"]) {
    if (typeof target[key] === "string") return target[key] as string;
  }
  try {
    return JSON.stringify(target, null, 2);
  } catch {
    return String(target);
  }
}

function ToolStepRow({
  step,
  onToggle,
}: {
  step: ExecutionStep;
  onToggle: () => void;
}) {
  const human = formatHumanStep(step);
  const input = formatInput(step.input);

  return (
    <li className={`execution-step is-${step.state}`}>
      <button
        type="button"
        className="execution-step-toggle"
        onClick={onToggle}
        aria-expanded={step.expanded}
        aria-label={human.detail ? `${human.headline}：${human.detail}` : human.headline}
      >
        <StatusIcon state={step.state} />
        <span className="execution-step-copy">
          <strong>{human.headline}</strong>
          {human.detail && <span>{human.detail}</span>}
        </span>
        {step.expanded ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronRight size={14} aria-hidden="true" />
        )}
      </button>
      {step.expanded && (
        <div className="execution-step-detail">
          {input && (
            <div>
              <span className="execution-detail-label">输入</span>
              <pre>{input}</pre>
            </div>
          )}
          {step.result && (
            <div>
              <span className="execution-detail-label">
                {step.isError ? "错误" : "输出"}
              </span>
              <pre>{step.result}</pre>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function ExecutionTimeline({ model, onToggleStep }: ExecutionTimelineProps) {
  const { t } = useTranslation();
  const terminal = isTurnTerminal(model.state);
  const [reasoningOpen, setReasoningOpen] = useState(!terminal);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const reasoningText = model.reasoning
    .map((segment) => segment.text)
    .filter((text) => text.trim())
    .join("\n");
  const reasoningStreaming = model.reasoning.some((segment) => segment.streaming);
  const effectivePlan = model.plan.length > 0 ? model.plan : deriveFallbackPlan(model.steps, terminal);
  const hasPlan = effectivePlan.length > 0;
  const hasContent =
    model.state !== "idle" ||
    Boolean(reasoningText) ||
    hasPlan ||
    model.steps.length > 0;

  useEffect(() => {
    setReasoningOpen(!isTurnTerminal(model.state));
    // 默认收起细粒度步骤列表（即便有中间步骤失败也不自动爆开刷屏），仅在等待用户批准时自动展开
    setDetailsOpen(model.state === "awaiting_approval");
  }, [model.turnId, model.state]);

  if (!hasContent) return null;

  const completed = model.state === "completed";
  const hasDetails = Boolean(reasoningText) || hasPlan || model.steps.length > 0;

  // 简单对话（无工具/规划/思考）完成后直接隐藏，不残留转圈或占位条
  if (completed && !hasDetails) return null;

  const activeStep =
    model.steps.find((step) => step.state === "awaiting_approval") ??
    model.steps.find((step) => step.state === "running") ??
    model.steps[model.steps.length - 1];
  const activePlan = effectivePlan.find((item) => item.status === "in_progress");
  const completedStepsCount = model.steps.filter((step) => step.state === "completed").length;
  const failedStepsCount = model.steps.filter((step) => step.state === "failed").length;
  const completedPlanCount = effectivePlan.filter((item) => item.status === "completed").length;

  const activeHuman = activeStep ? formatHumanStep(activeStep) : null;

  const tickerKey = activeStep
    ? `${activeStep.id}:${activeStep.state}`
    : activePlan
      ? `plan:${activePlan.id}`
      : reasoningStreaming
        ? "reasoning:streaming"
        : `state:${model.state}`;

  const tickerState: StepState =
    model.state === "completed"
      ? "completed"
      : model.state === "failed"
        ? "failed"
        : model.state === "cancelled"
          ? "cancelled"
          : activeStep
            ? activeStep.state
            : "running";

  const tickerTitle = activeHuman
    ? activeHuman.headline
    : reasoningStreaming
      ? t("chat.executionThinking")
      : activePlan
        ? `正在${activePlan.content.replace(/^正在/, "")}`
        : model.state === "failed"
          ? "执行遇到问题"
          : model.state === "cancelled"
            ? "已取消执行"
            : "正在思考处理中";

  const tickerDetail = activeHuman
    ? activeHuman.detail
    : activePlan && !hasPlan
      ? activePlan.content
      : reasoningText && !activeStep
        ? reasoningText.split(/\r?\n/).find((line) => line.trim()) ?? ""
        : "";

  // 复杂多步骤任务在执行中直接展示清晰中文任务规划卡片（参考卡片 + 下方当前单步操作条）
  const showInlinePlanCard = hasPlan && !completed;
  const hasExpandableSubDetails =
    Boolean(reasoningText) || model.steps.length > 0 || (hasPlan && completed);

  const completedLabel =
    model.steps.length > 0
      ? t("chat.executionCompletedCount", { count: model.steps.length })
      : hasPlan
        ? `已完成 ${completedPlanCount}/${effectivePlan.length} 项任务规划`
        : t("chat.executionCompleted");

  return (
    <section
      className={`execution-timeline is-${model.state}${detailsOpen ? " is-expanded" : ""}${showInlinePlanCard ? " has-plan-card" : ""}`}
      aria-label={t("chat.executionTitle")}
    >
      {showInlinePlanCard && (
        <div className="execution-plan-card">
          <ol className="execution-plan-card-list" aria-label={t("chat.executionPlan")}>
            {effectivePlan.map((item) => {
              const state = planState(item.status);
              return (
                <li key={item.id} className={`execution-plan-card-item is-${state}`}>
                  <PlanStatusIcon status={item.status} />
                  <span>{item.content}</span>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      <div className={`execution-timeline-surface${showInlinePlanCard ? " is-under-plan" : ""}`}>
        {completed && hasDetails ? (
          <button
            type="button"
            className="execution-reasoning-toggle execution-completed-toggle"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <CircleCheck size={15} className="execution-status-icon is-completed" aria-hidden="true" />
            <span>{completedLabel}</span>
            {failedStepsCount > 0 && (
              <span className="execution-inline-warn-pill">{failedStepsCount} 步异常</span>
            )}
            <ChevronDown
              size={14}
              className={`execution-expand-chevron${detailsOpen ? " is-open" : ""}`}
              aria-hidden="true"
            />
          </button>
        ) : (
          <div className="execution-ticker-bar" role="status" aria-live="polite">
            <div className="execution-ticker-viewport">
              <div key={tickerKey} className="execution-ticker-item">
                {reasoningStreaming && !activeStep ? (
                  <BrainCircuit
                    size={15}
                    strokeWidth={1.9}
                    className="execution-status-icon is-running"
                    role="img"
                    aria-label={t("chat.executionThinking")}
                  />
                ) : (
                  <StatusIcon state={tickerState} />
                )}
                <span className="execution-ticker-copy">
                  <strong>{tickerTitle}</strong>
                  {tickerDetail && <span>{tickerDetail}</span>}
                </span>
              </div>
            </div>
            <div className="execution-ticker-actions">
              {model.steps.length > 0 && (
                <span
                  className="execution-hud-counter"
                  aria-label={`步骤进度 ${completedStepsCount}/${model.steps.length}`}
                >
                  {completedStepsCount}/{model.steps.length}
                </span>
              )}
              {hasExpandableSubDetails && (
                <button
                  type="button"
                  className="execution-expand-btn"
                  aria-expanded={detailsOpen}
                  aria-label={detailsOpen ? "收起执行步骤" : "展开全部执行步骤"}
                  title={detailsOpen ? "收起执行步骤" : "展开全部执行步骤"}
                  onClick={() => setDetailsOpen((open) => !open)}
                >
                  <span>{detailsOpen ? "收起" : "详情"}</span>
                  <ChevronRight
                    size={14}
                    className={`execution-expand-chevron is-right${detailsOpen ? " is-open" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>
          </div>
        )}

        {detailsOpen && hasDetails && (
          <div className="execution-drawer-body">
            {reasoningText && (
              <div className="execution-reasoning">
                <button
                  type="button"
                  className="execution-reasoning-toggle"
                  onClick={() => setReasoningOpen((open) => !open)}
                  aria-expanded={reasoningOpen}
                  aria-label={t("chat.executionReasoning")}
                >
                  <BrainCircuit
                    size={15}
                    strokeWidth={1.8}
                    className={reasoningStreaming ? "is-running" : ""}
                    role="img"
                    aria-label={reasoningStreaming ? t("chat.executionThinking") : t("chat.executionReasoning")}
                  />
                  <span>{reasoningStreaming ? t("chat.executionThinking") : t("chat.executionReasoning")}</span>
                  {reasoningOpen ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                </button>
                {reasoningOpen && <p className="execution-reasoning-text">{reasoningText}</p>}
              </div>
            )}

            {hasPlan && completed && (
              <ol className="execution-plan" aria-label={t("chat.executionPlan")}>
                {effectivePlan.map((item) => {
                  const state = planState(item.status);
                  return (
                    <li key={item.id} className={`execution-plan-item is-${state}`}>
                      <StatusIcon state={state} />
                      <span>{item.content}</span>
                    </li>
                  );
                })}
              </ol>
            )}

            {model.steps.length > 0 && (
              <ol className="execution-steps" aria-label={t("chat.executionTools")}>
                {model.steps.map((step) => (
                  <ToolStepRow
                    key={step.id}
                    step={step}
                    onToggle={() => onToggleStep(step.id)}
                  />
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
