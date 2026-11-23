import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, FileText, Globe2, MessageSquarePlus, Plus, RotateCw, Square, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { useTranslation } from "react-i18next";
import { openPath, type SessionArtifact } from "../../services/tauri";
import type { ExecutionStep } from "./execution/types";
import type { WorkbenchAnnotation } from "./annotation/types";
import ArtifactPreview from "./ArtifactPreview";
import {
  browserAddress, browserLinks, controlBrowserPane, openNativeWorkbenchBrowser, syncBrowserPane,
  type PaneControl, type PaneEvent,
} from "./workbenchBrowserBridge";
import "./WorkbenchBrowser.css";

const MAX_TABS = 12;
type Tab =
  | { id: string; kind: "new" }
  | { id: string; kind: "document"; artifact: SessionArtifact }
  | { id: string; kind: "web"; requested: string; current: string; title: string; loading: boolean; back: boolean; forward: boolean; error?: string };

type OpenPage = { url: string; title: string };
interface Props {
  visible: boolean;
  sessionId: string;
  target?: OpenPage | null;
  documentTarget: SessionArtifact | null;
  artifacts: SessionArtifact[];
  steps: ExecutionStep[];
  running: boolean;
  canAnnotate: boolean;
  annotations: WorkbenchAnnotation[];
  focusedAnnotationId?: string | null;
  onStageAnnotation: (annotation: WorkbenchAnnotation) => void;
}

const blankTab = (): Tab => ({ id: crypto.randomUUID(), kind: "new" });
const canPreview = (artifact: SessionArtifact) => ["pdf", "html"].includes(artifact.artifact_type)
  || /\.(?:html?|pdf)(?:$|[?#])/i.test(artifact.uri ?? artifact.name);
export { canPreview as browserCanPreviewArtifact };

export default function WorkbenchBrowser({
  visible, sessionId, target, documentTarget, artifacts, steps, running, canAnnotate,
  annotations, focusedAnnotationId, onStageAnnotation,
}: Props) {
  const { t } = useTranslation();
  const [tabs, setTabs] = useState<Tab[]>(() => [blankTab()]);
  const [selected, setSelected] = useState<string | null>(null);
  const active = tabs.find(tab => tab.id === selected) ?? tabs[0];
  const website = active.kind === "web" ? active : null;
  const url = website?.current || website?.requested || "";
  const [draft, setDraft] = useState("");
  const [ready, setReady] = useState(false);
  const [inputError, setInputError] = useState("");
  const [surfaceError, setSurfaceError] = useState("");
  const [retry, setRetry] = useState(0);
  const [annotationOpen, setAnnotationOpen] = useState(false);
  const [annotationId, setAnnotationId] = useState<string | undefined>();
  const [comment, setComment] = useState("");
  const frameRef = useRef<HTMLDivElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef(tabs);
  const activeRef = useRef(active);
  const visibleRef = useRef(visible);
  const editing = useRef(false);
  tabsRef.current = tabs;
  activeRef.current = active;
  visibleRef.current = visible;

  const openPage = useCallback((raw: string, title = "", inCurrent = false) => {
    const normalized = browserAddress(raw);
    if (!normalized) {
      setInputError(t("chat.browserInvalidAddress"));
      return;
    }
    const current = activeRef.current;
    const list = tabsRef.current;
    const duplicate = !inCurrent && list.find(tab => tab.kind === "web" && (tab.current === normalized || tab.requested === normalized));
    if (duplicate) {
      setSelected(duplicate.id);
      return;
    }
    const replace = inCurrent || current.kind === "new";
    if (!replace && list.length >= MAX_TABS) {
      setInputError(t("chat.browserTooManyTabs"));
      return;
    }
    if (inCurrent && current.kind === "web" && (current.current || current.requested) === normalized) {
      setSurfaceError("");
      if (surfaceError) setRetry(value => value + 1);
      else void controlBrowserPane(current.id, "reload").catch(error => setSurfaceError(String(error)));
      return;
    }
    setInputError("");
    setSurfaceError("");
    const id = replace ? current.id : crypto.randomUUID();
    const page: Tab = { id, kind: "web", requested: normalized, current: "", title, loading: true, back: false, forward: false };
    setTabs(previous => replace ? previous.map(tab => tab.id === id ? page : tab) : [...previous, page]);
    setSelected(id);
  }, [surfaceError, t]);
  const openPageRef = useRef(openPage);
  openPageRef.current = openPage;

  const openDocument = useCallback((artifact: SessionArtifact) => {
    const list = tabsRef.current;
    const previous = list.find(tab => tab.kind === "document" && tab.artifact.id === artifact.id);
    if (previous) {
      setSelected(previous.id);
      return;
    }
    const current = activeRef.current;
    if (current.kind !== "new" && list.length >= MAX_TABS) {
      setInputError(t("chat.browserTooManyTabs"));
      return;
    }
    const id = current.kind === "new" ? current.id : crypto.randomUUID();
    const next: Tab = { id, kind: "document", artifact };
    setTabs(items => current.kind === "new" ? items.map(tab => tab.id === id ? next : tab) : [...items, next]);
    setSelected(id);
  }, [t]);

  useEffect(() => {
    let cancelled = false;
    const unlisten = listen<PaneEvent>("workbench-browser-event", ({ payload }) => {
      if (cancelled) return;
      if (payload.phase === "new_tab") {
        if (visibleRef.current && activeRef.current.id === payload.tab) openPageRef.current(payload.url);
        return;
      }
      setTabs(previous => previous.map(tab => {
        if (tab.id !== payload.tab || tab.kind !== "web") return tab;
        return {
          ...tab,
          current: browserAddress(payload.url) ?? tab.current,
          title: payload.title || tab.title,
          back: payload.canGoBack,
          forward: payload.canGoForward,
          loading: payload.phase === "loading" ? true : payload.phase === "done" ? false : tab.loading,
          error: payload.phase === "loading" ? undefined : payload.phase === "done" ? (payload.error === null ? undefined : t("chat.browserLoadFailed")) : tab.error,
        };
      }));
    });
    unlisten.then(() => { if (!cancelled) setReady(true); }).catch(error => { if (!cancelled) setSurfaceError(String(error)); });
    return () => { cancelled = true; void unlisten.then(dispose => dispose()).catch(() => {}); };
  }, [t]);

  useEffect(() => { if (target) openPageRef.current(target.url, target.title); }, [target]);
  useEffect(() => { if (documentTarget) openDocument(documentTarget); }, [documentTarget, openDocument]);
  useEffect(() => () => {
    void syncBrowserPane(null).catch(() => {});
    for (const tab of tabsRef.current) {
      if (tab.kind === "web") void controlBrowserPane(tab.id, "close").catch(() => {});
    }
  }, []);

  useEffect(() => {
    editing.current = false;
    setInputError("");
    setSurfaceError("");
    setAnnotationOpen(false);
    setAnnotationId(undefined);
    setComment("");
    setDraft(url);
  }, [active.id]); // Switching tabs replaces an unfinished address edit.

  useEffect(() => { if (!editing.current) setDraft(url); }, [url]);
  useEffect(() => {
    const item = annotations.find(annotation => annotation.id === focusedAnnotationId && annotation.target.type === "browser");
    if (!item || item.target.type !== "browser") return;
    openPageRef.current(item.target.uri, item.target.title);
    setAnnotationId(item.id);
    setComment(item.comment);
    setAnnotationOpen(true);
  }, [annotations, focusedAnnotationId]);

  const readyUrl = website?.requested;
  const browserBlocked = !visible || !ready || !readyUrl || annotationOpen || Boolean(website?.error || surfaceError);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (browserBlocked || !frame || !readyUrl) {
      void syncBrowserPane(null).catch(() => {});
      return;
    }
    let disposed = false;
    let animation = 0;
    let previous = "";
    let pending = false;
    let dirty = false;
    const measure = () => {
      if (disposed) return;
      const bounds = frame.getBoundingClientRect();
      const overlays = document.querySelector('[aria-modal="true"], dialog[open], .permission-overlay, .conversation-context-menu, [data-browser-overlay]');
      const scale = window.devicePixelRatio;
      const x = Math.round(bounds.left * scale);
      const y = Math.round(bounds.top * scale);
      const width = Math.round(bounds.right * scale) - x;
      const height = Math.round(bounds.bottom * scale) - y;
      const surface = document.hidden || overlays || width < 8 || height < 8
        ? null : { tab: active.id, url: readyUrl, bounds: { x, y, width, height } };
      const key = JSON.stringify(surface);
      if (key === previous) return;
      if (pending) { dirty = true; return; }
      previous = key;
      pending = true;
      void syncBrowserPane(surface).catch(error => {
        if (!disposed) setSurfaceError(String(error));
      }).finally(() => {
        pending = false;
        if (dirty && !disposed) { dirty = false; schedule(); }
      });
    };
    const schedule = () => {
      cancelAnimationFrame(animation);
      animation = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(frame);
    if (frame.parentElement) resize.observe(frame.parentElement);
    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-modal", "open", "hidden"] });
    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(animation);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", schedule);
      void syncBrowserPane(null).catch(() => {});
    };
  }, [active.id, browserBlocked, readyUrl, retry]);

  const sources = useMemo(() => browserLinks(steps), [steps]);
  const recentDocuments = useMemo(() => artifacts.filter(canPreview).slice(0, 5), [artifacts]);
  const addTab = () => {
    if (tabs.length >= MAX_TABS) return;
    const next = blankTab();
    setTabs(previous => [...previous, next]);
    setSelected(next.id);
    addressRef.current?.focus();
  };
  const closeTab = (id: string) => {
    const index = tabs.findIndex(tab => tab.id === id);
    const remaining = tabs.filter(tab => tab.id !== id);
    if (!remaining.length) remaining.push(blankTab());
    setTabs(remaining);
    if (active.id === id) setSelected(remaining[Math.min(index, remaining.length - 1)].id);
    if (tabs[index]?.kind === "web") void controlBrowserPane(id, "close").catch(() => {});
  };
  const navigate = (action: PaneControl) => {
    if (!website) return;
    if (action === "reload" && (website.error || surfaceError)) {
      setSurfaceError("");
      setTabs(previous => previous.map(tab => tab.id === website.id ? { ...website, error: undefined, loading: true } : tab));
      void controlBrowserPane(website.id, "close").catch(() => {});
      setRetry(value => value + 1);
      return;
    }
    if (action === "stop") setTabs(previous => previous.map(tab => tab.id === website.id ? { ...website, loading: false } : tab));
    void controlBrowserPane(website.id, action).catch(error => setSurfaceError(String(error)));
  };
  const iconButton = (label: string, Icon: typeof ArrowLeft, onClick: () => void, disabled = false) =>
    <button className="workbench-icon-button" type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}><Icon size={15} /></button>;
  const annotationTarget = website ? { type: "browser" as const, id: website.id, title: website.title || url, uri: url } : null;

  return <section className="workspace-browser" hidden={!visible} aria-label={t("chat.workbenchBrowser")}>
    <div className="workspace-browser-tabbar">
      <div className="workspace-browser-tablist" role="tablist" aria-label={t("chat.browserTabs")}>
        {tabs.map(tab => {
          const label = tab.kind === "web" ? tab.title || new URL(tab.requested).hostname : tab.kind === "document" ? tab.artifact.name : t("chat.browserNewTab");
          const Icon = tab.kind === "document" ? FileText : Globe2;
          return <div key={tab.id} className={tab.id === active.id ? "is-active" : ""}>
            <button type="button" role="tab" aria-selected={tab.id === active.id} title={label} onClick={() => setSelected(tab.id)}>
              <Icon size={13} /><span>{label}</span>
            </button>
            {iconButton(t("chat.browserCloseTab"), X, () => closeTab(tab.id))}
          </div>;
        })}
      </div>
      {iconButton(t("chat.browserNewTab"), Plus, addTab, tabs.length >= MAX_TABS)}
    </div>
    <div className="workspace-browser-toolbar">
      <div className="workspace-browser-nav">
        {iconButton(t("chat.browserBack"), ArrowLeft, () => navigate("back"), !website?.back || annotationOpen)}
        {iconButton(t("chat.browserForward"), ArrowRight, () => navigate("forward"), !website?.forward || annotationOpen)}
        {website?.loading && !surfaceError && !website.error
          ? iconButton(t("chat.browserStop"), Square, () => navigate("stop"), annotationOpen)
          : iconButton(t("chat.browserReload"), RotateCw, () => navigate("reload"), !website || annotationOpen)}
      </div>
      <form className="workspace-browser-address" onSubmit={event => {
        event.preventDefault();
        const submitted = draft;
        editing.current = false;
        setAnnotationOpen(false);
        openPage(submitted, "", true);
      }}>
        <input ref={addressRef} value={draft} aria-label={t("chat.browserAddress")} placeholder={t("chat.browserAddressPlaceholder")}
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          onFocus={event => { editing.current = true; event.currentTarget.select(); }}
          onChange={event => setDraft(event.target.value)}
          onBlur={() => { editing.current = false; }}
          onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setDraft(url); event.currentTarget.blur(); } }} />
      </form>
      {iconButton(t("chat.annotationPage"), MessageSquarePlus, () => {
        setAnnotationOpen(open => !open);
        setAnnotationId(undefined);
        setComment("");
      }, !canAnnotate || (!website && active.kind !== "document") || running)}
      {iconButton(t("chat.workbenchSystemBrowser"), ExternalLink, () => { void openPath(url).catch(error => setInputError(String(error))); }, !website)}
    </div>
    {inputError && <div className="workspace-browser-message" role="alert">{inputError}</div>}
    {active.kind === "document" ? <div className="workspace-browser-document">
      <ArtifactPreview key={active.artifact.id} artifact={active.artifact} sessionId={sessionId}
        annotationMode={annotationOpen && !running} annotations={annotations} focusedAnnotationId={focusedAnnotationId}
        onStageAnnotation={onStageAnnotation} onCancelAnnotation={() => setAnnotationOpen(false)} />
    </div> : website ? <div className="workspace-browser-viewport" ref={frameRef}>
      {annotationOpen && annotationTarget ? <div className="workbench-browser-comment">
        <textarea autoFocus value={comment} onChange={event => setComment(event.target.value)}
          placeholder={t("chat.annotationPlaceholder")} maxLength={2000} disabled={running} />
        <div>
          <button type="button" className="workbench-secondary-command" onClick={() => setAnnotationOpen(false)}>{t("chat.annotationCancel")}</button>
          <button type="button" className="workbench-primary-command" disabled={running || !comment.trim()} onClick={() => {
            onStageAnnotation({ id: annotationId ?? crypto.randomUUID(), sessionId, target: annotationTarget,
              selection: { type: "page", url }, comment: comment.trim(), status: "staged" });
            setAnnotationOpen(false);
          }}>{t("chat.annotationStage")}</button>
        </div>
      </div> : (surfaceError || website.error) ? <div className="workspace-browser-error" role="alert">
        <strong>{surfaceError || website.error}</strong>
        <button className="workbench-secondary-command" type="button" onClick={() => navigate("reload")}>{t("chat.browserReload")}</button>
        <button className="workbench-secondary-command" type="button" onClick={() => { void openNativeWorkbenchBrowser(url).catch(error => setInputError(String(error))); }}>{t("chat.browserSeparateWindow")}</button>
      </div> : null}
    </div> : <div className="workspace-browser-home">
      <form onSubmit={event => { event.preventDefault(); openPage(draft, "", true); }}>
        <Globe2 size={17} />
        <input aria-label={t("chat.browserHomeAddress")} placeholder={t("chat.browserAddressPlaceholder")}
          value={draft} onChange={event => setDraft(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </form>
      {sources.length > 0 && <div><h3>{t("chat.browserSources")}</h3>{sources.map(source =>
        <button key={source.url} type="button" onClick={() => openPage(source.url, source.title)}><Globe2 size={14} /><span>{source.title}</span></button>
      )}</div>}
      {recentDocuments.length > 0 && <div><h3>{t("chat.workbenchArtifacts")}</h3>{recentDocuments.map(artifact =>
        <button key={artifact.id} type="button" onClick={() => openDocument(artifact)}><FileText size={14} /><span>{artifact.name}</span></button>
      )}</div>}
    </div>}
  </section>;
}
