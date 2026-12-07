import { AlertCircle, FileImage, FileMusic, FileVideo, Sparkles } from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import HarvisProgress, { harvisPhaseLabel } from "../Creative/HarvisProgress";
import { useWindowsHarvisJobs } from "../Creative/useWindowsHarvisJobs";
import { localPathToUri } from "../../utils/linkify";

const labels = { image: "图片", music: "音乐", video: "视频", tts: "语音" };

export function sanitizeHarvisError(raw: string): string {
  const text = raw.trim();
  if (!text) return "Harvis 创作请求未能提交，请稍后重试。";
  if (/\b413\b|Payload Too Large|Request Entity Too Large/i.test(text)) {
    return "参考图文件过大，超出服务端上传限制，请压缩图片后重试。";
  }
  if (/<html|<body|<!doctype/i.test(text)) {
    const statusMatch = text.match(/HTTP\s+(\d{3})/i) ?? text.match(/\b([45]\d{2})\b/);
    return statusMatch
      ? `Harvis 服务暂时返回错误（HTTP ${statusMatch[1]}），请稍后重试。`
      : "Harvis 服务暂时不可用，请稍后重试。";
  }
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function HarvisErrorCard({ message }: { message: string }) {
  return (
    <article className="harvis-chat-job" role="alert">
      <header className="harvis-chat-job-head">
        <div className="harvis-chat-job-title">
          <span className="harvis-chat-job-icon" aria-hidden="true">
            <AlertCircle size={15} />
          </span>
          <strong>Harvis 创作</strong>
        </div>
        <div className="harvis-chat-job-meta">
          <span className="harvis-chat-badge is-failed">提交失败</span>
        </div>
      </header>
      <p className="harvis-chat-error">{sanitizeHarvisError(message)}</p>
    </article>
  );
}

export default function HarvisChatJobs({ sessionId, onOpen, onOpenUrl }: {
  sessionId: string;
  onOpen: (uri: string) => void;
  onOpenUrl: (url: string, title?: string) => void;
}) {
  const { jobs, error } = useWindowsHarvisJobs(true, sessionId);
  const [save, setSave] = useState<{ session: string; id?: string; error?: string }>();
  if (!jobs.length && !error) return null;
  return (
    <section className="harvis-chat-jobs" aria-label="本会话 Harvis 创作">
      {jobs.slice(0, 12).reverse().map(job => {
        const Icon = job.kind === "image" ? FileImage : job.kind === "video" ? FileVideo : FileMusic;
        const localPath = job.localPath;
        const remoteUrl = job.resultUrl && job.resultUrl.toLowerCase().startsWith("https://") ? job.resultUrl : null;
        const isActive = job.phase === "queued" || job.phase === "submitting" || job.phase === "generating" || job.phase === "saving";
        const badgeText = isActive ? "创作中" : job.status === "succeeded" ? "已完成" : harvisPhaseLabel[job.phase];
        const badgeClass = isActive
          ? "harvis-chat-badge"
          : job.status === "succeeded"
            ? "harvis-chat-badge is-succeeded"
            : "harvis-chat-badge is-failed";
        return (
          <article className={`harvis-chat-job${isActive ? " is-active" : ""}`} key={job.taskId}>
            <header className="harvis-chat-job-head">
              <div className="harvis-chat-job-title">
                <span className="harvis-chat-job-icon" aria-hidden="true">
                  {isActive ? <Sparkles size={15} /> : <Icon size={15} />}
                </span>
                <strong>Harvis 创作 · {labels[job.kind]}</strong>
              </div>
              <div className="harvis-chat-job-meta">
                <span className={badgeClass}>{badgeText}</span>
                {job.model && <small>{job.model}</small>}
              </div>
            </header>
            {job.prompt && <p className="harvis-chat-prompt" title={job.prompt}>{job.prompt}</p>}
            {job.status === "failed" ? <strong>{harvisPhaseLabel[job.phase]}</strong> :
              <HarvisProgress phase={job.phase} progress={job.progress} />}
            {job.errorMessage && <p className="harvis-chat-error">{sanitizeHarvisError(job.errorMessage)}</p>}
            {job.queryError && <p>{sanitizeHarvisError(job.queryError)}</p>}
            {job.status === "succeeded" && (localPath || remoteUrl || job.canSaveToWorkspace) && (
              <footer>
                {(localPath || remoteUrl) && <button type="button" className="btn btn-secondary"
                  onClick={() => {
                    if (localPath) onOpen(localPathToUri(localPath));
                    else if (remoteUrl) onOpenUrl(remoteUrl, `Harvis ${labels[job.kind]}成品`);
                  }}>
                  {localPath ? "预览成品" : "打开在线成品"}
                </button>}
                {!localPath && job.canSaveToWorkspace && <button type="button" className="btn btn-secondary"
                  disabled={save?.session === sessionId && save.id === job.taskId}
                  onClick={async () => {
                    setSave({ session: sessionId, id: job.taskId });
                    try {
                      await invoke("windows_harvis_save_to_workspace", { sessionId, taskId: job.taskId });
                      setSave({ session: sessionId });
                    } catch (error) {
                      setSave({ session: sessionId, error: String(error) });
                    }
                  }}>
                  保存到工作区
                </button>}
              </footer>
            )}
          </article>
        );
      })}
      {error && <HarvisErrorCard message={error} />}
      {save?.session === sessionId && save.error && <HarvisErrorCard message={save.error} />}
    </section>
  );
}
