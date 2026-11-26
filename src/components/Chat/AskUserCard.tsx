import { useState } from "react";
import { Check, HelpCircle, SendHorizontal } from "lucide-react";
import "./AskUserCard.css";

export interface AskUserOption {
  label: string;
  description?: string;
}

export interface AskUserQuestion {
  id: string;
  header?: string;
  question: string;
  multiSelect?: boolean;
  isOther?: boolean;
  isSecret?: boolean;
  options?: AskUserOption[] | null;
}

export interface AskUserRequestPayload {
  requestId: string;
  questions: AskUserQuestion[];
}

interface AskUserCardProps {
  request: AskUserRequestPayload;
  onSubmit: (requestId: string, answers: Record<string, { answers: string[] }>, cancelled: boolean) => Promise<void>;
}

export default function AskUserCard({ request, onSubmit }: AskUserCardProps) {
  const [selectedByQ, setSelectedByQ] = useState<Record<string, string[]>>({});
  const [otherTextByQ, setOtherTextByQ] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleOption = (q: AskUserQuestion, label: string) => {
    setSelectedByQ((prev) => {
      const current = prev[q.id] ?? [];
      if (q.multiSelect) {
        const exists = current.includes(label);
        return {
          ...prev,
          [q.id]: exists ? current.filter((x) => x !== label) : [...current, label],
        };
      }
      return { ...prev, [q.id]: [label] };
    });
  };

  const canSubmit = request.questions.every((q) => {
    const picked = selectedByQ[q.id] ?? [];
    const typed = (otherTextByQ[q.id] ?? "").trim();
    return picked.length > 0 || typed.length > 0;
  });

  const handleConfirm = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const answers: Record<string, { answers: string[] }> = {};
      for (const q of request.questions) {
        const picked = [...(selectedByQ[q.id] ?? [])];
        const typed = (otherTextByQ[q.id] ?? "").trim();
        if (typed) picked.push(typed);
        answers[q.id] = { answers: picked };
      }
      await onSubmit(request.requestId, answers, false);
    } catch (e) {
      setError(String(e));
      setSubmitting(false);
    }
  };

  const handleSkip = async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(request.requestId, {}, true);
    } catch (e) {
      setError(String(e));
      setSubmitting(false);
    }
  };

  return (
    <div className="ask-user-card" role="dialog" aria-label="小亨请求你的确认">
      <div className="ask-user-card-head">
        <span className="ask-user-badge">
          <HelpCircle size={13} />
          小亨需要你确认后继续执行
        </span>
      </div>

      {request.questions.map((q) => {
        const options = q.options ?? [];
        const picked = selectedByQ[q.id] ?? [];
        const showInput = options.length === 0 || q.isOther !== false;
        return (
          <div key={q.id} className="ask-user-question-block">
            {q.header && <span className="ask-user-question-header">{q.header}</span>}
            <p className="ask-user-question-text">{q.question}</p>

            {options.length > 0 && (
              <div className="ask-user-options">
                {options.map((opt) => {
                  const isSelected = picked.includes(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      disabled={submitting}
                      className={`ask-user-option ${isSelected ? "selected" : ""}`}
                      onClick={() => toggleOption(q, opt.label)}
                    >
                      <span className="ask-user-option-title">
                        {isSelected && <Check size={13} />}
                        {opt.label}
                      </span>
                      {opt.description && (
                        <span className="ask-user-option-desc">{opt.description}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {showInput && (
              <input
                type={q.isSecret ? "password" : "text"}
                className="ask-user-other-input"
                disabled={submitting}
                placeholder={options.length > 0 ? "或者补充自定义方案 / 关键信息…" : "请输入关键信息…"}
                value={otherTextByQ[q.id] ?? ""}
                onChange={(e) => setOtherTextByQ((prev) => ({ ...prev, [q.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && canSubmit) {
                    e.preventDefault();
                    void handleConfirm();
                  }
                }}
              />
            )}
          </div>
        );
      })}

      {error && <div style={{ color: "#e11d48", fontSize: 12 }}>{error}</div>}

      <div className="ask-user-actions">
        <button type="button" className="ask-user-btn" onClick={handleSkip} disabled={submitting}>
          跳过，由小亨自行决定
        </button>
        <button
          type="button"
          className="ask-user-btn ask-user-btn--primary"
          onClick={handleConfirm}
          disabled={!canSubmit || submitting}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <SendHorizontal size={13} />
            {submitting ? "提交中…" : "确认并继续"}
          </span>
        </button>
      </div>
    </div>
  );
}
