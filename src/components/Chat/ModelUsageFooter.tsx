import { useState } from "react";
import { ChevronRight, Gauge } from "lucide-react";
import type { ContextUsageSnapshot } from "../../store";
import { useAnimatedPresence } from "../../hooks/useAnimatedPresence";

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

function UsageRingMini({ pct }: { pct: number }) {
  const clamped = Math.min(100, Math.max(0, pct));
  const leftPct = Math.max(0, 100 - clamped);
  const size = 18;
  const stroke = 2.4;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - leftPct / 100);
  const color =
    clamped >= 90 ? "#ef4444" :
    clamped >= 70 ? "#f59e0b" :
    "#34d399";

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="model-usage-ring-svg" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--spatial-border-default, var(--border))" strokeWidth={stroke} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

interface ModelUsageFooterProps {
  usage: ContextUsageSnapshot | undefined;
  modelName: string;
  onOpenUsagePanel?: () => void;
}

export default function ModelUsageFooter({ usage, modelName, onOpenUsagePanel }: ModelUsageFooterProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverPresence = useAnimatedPresence(popoverOpen, 175);

  const hasUsage = Boolean(usage && usage.triggerThreshold > 0);
  const usedPct = hasUsage && usage ? Math.min(100, Math.max(0, (usage.estimatedInputTokens / usage.triggerThreshold) * 100)) : 0;
  const leftPct = Math.max(0, Math.round(100 - usedPct));

  return (
    <div
      className="model-usage-footer-wrap"
      onMouseEnter={() => setPopoverOpen(true)}
      onMouseLeave={() => setPopoverOpen(false)}
    >
      <button
        type="button"
        className={`model-usage-trigger portal-lit${popoverOpen ? " is-active" : ""}`}
        aria-expanded={popoverOpen}
        onClick={() => setPopoverOpen((open) => !open)}
      >
        <Gauge size={14} strokeWidth={1.9} aria-hidden="true" />
        <span className="model-usage-trigger-label">查看用量</span>
        {hasUsage && <span className="model-usage-trigger-pct">{leftPct}% 剩余</span>}
        <ChevronRight size={14} strokeWidth={1.8} className="model-usage-trigger-chevron" aria-hidden="true" />
      </button>

      {popoverPresence.mounted && (
        <div
          className="model-usage-popover"
          data-state={popoverPresence.phase}
          role="region"
          aria-label="模型与会话用量分析"
        >
          <div className="model-usage-popover-title">用量分析</div>

          <div className="model-usage-section">
            <div className="model-usage-section-name">{modelName}</div>
            {hasUsage && usage ? (
              <>
                <div className="model-usage-row">
                  <div className="model-usage-row-meta">
                    <span>上下文余量</span>
                    <small>{formatTokens(usage.estimatedInputTokens)} / {formatTokens(usage.triggerThreshold)} tokens</small>
                  </div>
                  <div className="model-usage-row-right">
                    <span>{leftPct}% left</span>
                    <UsageRingMini pct={usedPct} />
                  </div>
                </div>
                <div className="model-usage-row">
                  <div className="model-usage-row-meta">
                    <span>累计输入</span>
                    <small>当前会话</small>
                  </div>
                  <div className="model-usage-row-right">
                    <span>{formatTokens(usage.cumulativeInputTokens)}</span>
                  </div>
                </div>
                <div className="model-usage-row">
                  <div className="model-usage-row-meta">
                    <span>累计输出</span>
                    <small>{usage.rollingSummaryVersion > 0 ? `已压缩摘要 v${usage.rollingSummaryVersion}` : "未触发摘要压缩"}</small>
                  </div>
                  <div className="model-usage-row-right">
                    <span>{formatTokens(usage.cumulativeOutputTokens)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="model-usage-empty">当前会话尚未产生上下文用量</div>
            )}
          </div>

          {onOpenUsagePanel && (
            <button
              type="button"
              className="model-usage-open-panel portal-lit"
              onClick={onOpenUsagePanel}
            >
              <span>打开详细用量面板</span>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
