import PortalButton, { pulsePortalButton } from "../PortalEffects/PortalButton";
import { Component, Fragment, useEffect, useLayoutEffect, useRef, useState, useCallback, useMemo, type ErrorInfo, type ReactNode } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import {
  ArrowUp,
  BrainCircuit,
  FolderOpen,
  Monitor,
  Search,
  Sparkles,
  Square,
  PanelRightOpen,
  MessageSquareText,
  FileOutput,
  FileText,
  Plus,
  RotateCcw,
  ChevronDown,
  ClipboardCopy,
  FolderInput,
  Mail,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { RootState, chatActions, sessionsActions, skillsActions, ToolStep, StreamingState, PlanTodoItem } from "../../store";
import { artifactsApi, chatApi, journalApi, sessionsApi, gatewayApi, AgentEventType, ChannelInfo, type ChatMessage, type Session, type SessionArtifact, type JournalChange } from "../../services/tauri";
import { openPath, skillsApi, type Skill } from "../../services/tauri";
import { ideApi } from "../../services/tauri/ide";
import { buildAttachmentFromBlob, buildAttachmentFromPath, isImageFilename, type PendingAttachmentItem } from "./composerUtils";
import { composerShortcut } from "./composerKeyboard";
import type { Settings } from "../../services/tauri";
import ReactMarkdown from "react-markdown";
import { messageImageSrc, safeMessageUrl } from "../../utils/messageImage";
import remarkGfm from "remark-gfm";
import InteractiveCard from "./InteractiveCard";
import AskUserCard, { type AskUserRequestPayload } from "./AskUserCard";
import ExecutionTimeline from "./ExecutionTimeline";
import AtelierLaunchpad, { mergeStarterPrompt } from "./AtelierLaunchpad";
import SiriFluidOrb from "./SiriFluidOrb";
import ModelUsageFooter from "./ModelUsageFooter";
import ConversationContextMenu, { type ConversationMenuAction } from "./ConversationContextMenu";
import { artifactFileActions, canUseFileMenu, type OpenArtifactMenu } from "./artifactFileMenu";
import HarvisChatJobs from "./HarvisChatJobs";
import WorkbenchPanel, { type WorkbenchBrowserTarget } from "./WorkbenchPanel";
import { supportsNativeWorkbenchBrowser } from "./workbenchBrowserBridge";
import { useWindowsWorkbenchWindow } from "./useWindowsWorkbenchWindow";
import MessageAttachments from "./MessageAttachments";
import { mainChatCapability } from "../../utils/providerCapabilities";
import {
  addAnnotation,
  annotationAnchor,
  emptyAnnotationDraft,
  markAnnotationSendFailed,
  markAnnotationSending,
  removeAnnotation,
  toCommentContext,
} from "./annotation/reducer";
import type { AnnotationDraftState, WorkbenchAnnotation, WorkbenchCommentContext } from "./annotation/types";
import GlobalSessionRail from "./GlobalSessionRail";
import MobileTaskCard, { type MobileSharedAttachment } from "./MobileTaskCard";
import { mergeMobileTaskEvents, projectMobileTaskCards, type MobileTaskEvent } from "./mobileTaskEvents";
import ComposerDropdown, { type ComposerMenuItem } from "./ComposerDropdown";
import { applyUiPatch, type UiPatch } from "./interactiveUi/patch";
import ConfirmDialog from "../ConfirmDialog";
import { useMacNativeDialog } from "../ui/useMacNativeDialog";
import {
  classifyMainChatSession,
  isInternalSession,
  isMainChatVisibleSession,
  pickMainChatActiveSession,
} from "../../utils/session";
import { composerSelectableSkills } from "../../utils/skills";
import {
  buildChatProjects,
  isLegacyInternalProjectPath,
  joinWorkspacePath,
  normalizeWorkspacePath,
  projectIdForWorkspace,
  projectNameFromPath,
  type ChatProject,
} from "../../utils/chatProjects";
import {
  handleInputHistoryKeyDown,
  pushInputHistory,
  resetInputHistoryNav,
  seedInputHistory,
} from "../../utils/inputHistory";
import "./Chat.css";

const IS_MACOS = navigator.userAgent.includes("Macintosh");

// ─── Mermaid diagram block ────────────────────────────────────────────────────
let mermaidPromise: Promise<{
  parse: (code: string, options?: { suppressErrors?: boolean }) => Promise<unknown>;
  render: (id: string, code: string) => Promise<{ svg: string }>;
}> | null = null;

function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then(({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, theme: "dark", securityLevel: "loose" });
      return mermaid;
    });
  }

  return mermaidPromise;
}

let mermaidIdCounter = 0;

class RenderErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[Chat] render boundary caught error:", error, info);
  }

  componentDidUpdate(prevProps: { fallback: ReactNode; children: ReactNode }) {
    if (this.state.hasError && prevProps.children !== this.props.children) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (this.state.hasError) return this.props.fallback;
    return this.props.children;
  }
}

function parsePersistedBlocks(raw?: string | null): Array<Record<string, unknown>> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parsePersistedAnnotations(raw?: string | null): WorkbenchCommentContext[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray(parsed.annotations)
        ? parsed.annotations
        : [];
    return items.filter((item: unknown): item is WorkbenchCommentContext => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Partial<WorkbenchCommentContext>;
      return typeof candidate.id === "string"
        && typeof candidate.comment === "string"
        && (candidate.target?.type === "artifact" || candidate.target?.type === "browser")
        && typeof candidate.selection?.type === "string";
    });
  } catch {
    return [];
  }
}

function persistedAnnotationLabel(annotation: WorkbenchCommentContext, index: number): string {
  const selection = annotation.selection;
  if (selection.type === "text_range") {
    const lines = selection.startLine === selection.endLine
      ? `第 ${selection.startLine} 行`
      : `第 ${selection.startLine}-${selection.endLine} 行`;
    return `批注 ${index + 1} · ${lines}`;
  }
  if (selection.type === "image_region" || selection.type === "point") {
    return selection.page
      ? `批注 ${index + 1} · 第 ${selection.page} 页`
      : `批注 ${index + 1} · ${annotation.target.title}`;
  }
  if (selection.type === "page") return `批注 ${index + 1} · 网页`;
  return `批注 ${index + 1} · ${annotation.target.title}`;
}

function mergePlanItems(existing: PlanTodoItem[], updates: PlanTodoItem[]): PlanTodoItem[] {
  const merged = [...existing];
  for (const update of updates) {
    const idx = merged.findIndex((item) => item.id === update.id);
    if (idx >= 0) merged[idx] = update;
    else merged.push(update);
  }
  return merged;
}

function reconstructPersistedTaskPanels(messages: ChatMessage[]): {
  toolSteps: ToolStep[];
  planItems: PlanTodoItem[];
} {
  let lastRealUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role === "user" && !msg.tool_results_json && !msg.id.startsWith("optimistic_")) {
      lastRealUserIdx = i;
      break;
    }
  }
  const turnMessages = messages.slice(lastRealUserIdx + 1);
  const resultByToolUseId = new Map<string, { content: string; isError: boolean }>();
  for (const msg of turnMessages) {
    for (const result of parsePersistedBlocks(msg.tool_results_json)) {
      const toolUseId = typeof result.tool_use_id === "string" ? result.tool_use_id : null;
      if (!toolUseId) continue;
      resultByToolUseId.set(toolUseId, {
        content: typeof result.content === "string" ? result.content : JSON.stringify(result.content ?? ""),
        isError: Boolean(result.is_error),
      });
    }
  }

  const toolSteps: ToolStep[] = [];
  let planItems: PlanTodoItem[] = [];

  for (const msg of turnMessages) {
    for (const call of parsePersistedBlocks(msg.tool_calls_json)) {
      const name = typeof call.name === "string" ? call.name : "";
      if (!name || name === "chat_ui") continue;
      const id =
        typeof call.id === "string" && call.id.trim()
          ? call.id
          : `${msg.id}_${toolSteps.length}`;
      const result = resultByToolUseId.get(id);
      toolSteps.push({
        id,
        name,
        input: call.input ?? null,
        completed: Boolean(result),
        expanded: false,
        result: result?.content,
        isError: result?.isError,
      });

      if (name !== "plan_todo" || result?.isError) continue;
      const input = (call.input ?? {}) as { merge?: unknown; todos?: unknown };
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const updates: PlanTodoItem[] = todos
        .map((item) => ({
          id: typeof item?.id === "string" ? item.id : "",
          content: typeof item?.content === "string" ? item.content : "",
          status:
            item?.status === "pending" ||
            item?.status === "in_progress" ||
            item?.status === "completed" ||
            item?.status === "cancelled"
              ? item.status
              : "pending",
        }))
        .filter((item) => item.id && item.content);
      if (updates.length === 0) continue;
      planItems = input.merge ? mergePlanItems(planItems, updates) : updates;
    }
  }

  return { toolSteps, planItems };
}

function MermaidBlock({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const idRef = useRef(`mermaid-${++mermaidIdCounter}`);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ref.current) return;
    let cancelled = false;
    const id = idRef.current;
    setError(null);
    ref.current.innerHTML = "";

    const render = async () => {
      try {
        const mermaid = await loadMermaid();
        await mermaid.parse(code, { suppressErrors: false });
        const { svg } = await mermaid.render(id, code);
        if (!cancelled && ref.current) {
          ref.current.innerHTML = svg;
        }
      } catch (e) {
        if (!cancelled) {
          console.warn("[Chat] Mermaid render failed, falling back to code block:", e);
          setError(String(e));
        }
      }
    };

    render();
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (error) {
    return (
      <pre className="code-block">
        <span className="code-lang">mermaid (parse error)</span>
        <code>{code}</code>
      </pre>
    );
  }
  return <div ref={ref} className="mermaid-block" />;
}

// ── Session classification ────────────────────────────────────────────────────

type SessionKind = "chat" | "im" | "cli";

type SessionLike = { source?: string | null; id?: string | null };


function classifySession(session: SessionLike | undefined | null): SessionKind {
  return classifyMainChatSession(session);
}


function formatTokenCount(value: number | null | undefined): string {
  const safe = Math.max(0, value ?? 0);
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${safe}`;
}

function formatContextTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString();
}

export type ChatNavigateTab = (
  tab: "skills" | "school" | "harmony-cut",
  opts?: { schoolSubTab?: "fish" | "koi"; projectId?: string | null; sessionId?: string | null },
) => void;

interface ChatProps {
  visible?: boolean;
  displayName?: string | null;
  onNavigateTab?: ChatNavigateTab;
  sidebarHost?: HTMLElement | null;
  sidebarCollapsed?: boolean;
  onFocusChat?: () => void;
  newChatRequest?: number;
}

const PROJECT_STORAGE_KEY = "workbuddy.chatProjectDirectories.v3";
const EMPTY_ARTIFACTS: SessionArtifact[] = [];
const LEGACY_PROJECT_STORAGE_PREFIX = "workbuddy.chatProjectDirectories.v2.";

function readProjectDirectories(): string[] {
  try {
    const current = localStorage.getItem(PROJECT_STORAGE_KEY);
    if (current !== null) {
      const parsed = JSON.parse(current);
      return Array.isArray(parsed)
        ? parsed.filter(
            (item): item is string =>
              typeof item === "string" && Boolean(item.trim()) && !isLegacyInternalProjectPath(item),
          )
        : [];
    }

    const migrated: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith(LEGACY_PROJECT_STORAGE_PREFIX)) continue;
      const parsed = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(parsed)) continue;
      for (const item of parsed) {
        if (typeof item !== "string" || !item.trim() || isLegacyInternalProjectPath(item)) continue;
        if (!migrated.some((path) => normalizeWorkspacePath(path) === normalizeWorkspacePath(item))) {
          migrated.push(item);
        }
      }
    }
    localStorage.setItem(PROJECT_STORAGE_KEY, JSON.stringify(migrated));
    return migrated;
  } catch {
    return [];
  }
}

const STEER_PREFIX_RE = /^\[插话引导\]\s*/;

function isSteerMessageContent(content: string): boolean {
  return STEER_PREFIX_RE.test(content.trimStart());
}

function stripSteerPrefix(content: string): string {
  return content.trimStart().replace(STEER_PREFIX_RE, "");
}

function buildSteerMessageGrouping(messages: Array<{ id: string; role: string; content: string }>) {
  const hiddenSteerIds = new Set<string>();
  const attachedSteersByMsgId = new Map<string, string[]>();
  let lastPrimaryUserId: string | null = null;
  for (const msg of messages) {
    if (msg.role === "user") {
      if (isSteerMessageContent(msg.content) && lastPrimaryUserId) {
        const list = attachedSteersByMsgId.get(lastPrimaryUserId) ?? [];
        list.push(stripSteerPrefix(msg.content));
        attachedSteersByMsgId.set(lastPrimaryUserId, list);
        hiddenSteerIds.add(msg.id);
      } else {
        lastPrimaryUserId = msg.id;
      }
    } else {
      lastPrimaryUserId = null;
    }
  }
  return { hiddenSteerIds, attachedSteersByMsgId };
}

export default function Chat({ visible = true, displayName, onNavigateTab, sidebarHost, sidebarCollapsed = false, onFocusChat, newChatRequest = 0 }: ChatProps = {}) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { sessions, activeSessionId, pendingMainChatNav } = useSelector((s: RootState) => s.sessions);
  const { messagesBySession, streaming, planBySession, isRunning, sessionOutcomes, contextUsage, executionBySession } = useSelector(
    (s: RootState) => s.chat
  );
  const settings = useSelector((s: RootState) => s.settings.settings) as Settings | null;
  const [mobileTaskEvents, setMobileTaskEvents] = useState<MobileTaskEvent[]>([]);
  const [mobileAttachments, setMobileAttachments] = useState<MobileSharedAttachment[]>([]);
  const [mobileTasks, setMobileTasks] = useState<Array<{ id: string; sessionId: string; status: string; result: string | null }>>([]);
  const mobileTaskEventsSession = useRef<string | null>(null);

  const [input, setInput] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  // File-journal review: files the agent changed in the last turn, per session.
  const [reviewBySession, setReviewBySession] = useState<Record<string, JournalChange[]>>({});
  const [undoingReview, setUndoingReview] = useState(false);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [sessionFilter, setSessionFilter] = useState<SessionKind>("chat");
  const [isDraft, setIsDraft] = useState(() => !activeSessionId);
  const [draftWorkspace, setDraftWorkspace] = useState("");
  const [projectDirectories, setProjectDirectories] = useState<string[]>(readProjectDirectories);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectParentDirectory, setProjectParentDirectory] = useState(() => settings?.workspace_root || "");
  const [projectCreateError, setProjectCreateError] = useState<string | null>(null);
  const [projectCreating, setProjectCreating] = useState(false);
  const [listenerReadySessionId, setListenerReadySessionId] = useState<string | null>(null);
  const [historyReadySessionId, setHistoryReadySessionId] = useState<string | null>(null);
  const [queuedFirstSend, setQueuedFirstSend] = useState<{
    sessionId: string;
    content: string;
    attachments: PendingAttachmentItem[];
    skills: Skill[];
    koi: { id: string; name: string; icon?: string } | null;
  } | null>(null);
  const lastNewChatRequestRef = useRef(newChatRequest);

  const pendingAutoSendRef = useRef<string | null>(null);

  // Pond IDE / Skills → main Chat: switch filter, session, and optional composer draft.
  useEffect(() => {
    if (!pendingMainChatNav) return;
    setSessionFilter(pendingMainChatNav.filter);
    if (pendingMainChatNav.sessionId) {
      setIsDraft(false);
      dispatch(sessionsActions.setActiveSession(pendingMainChatNav.sessionId));
      if (pendingMainChatNav.focusArtifacts) {
        const id = pendingMainChatNav.sessionId;
        setWorkbenchOpenBySession(current => ({ ...current, [id]: true }));
        setFocusedArtifactIdBySession(current => ({ ...current, [id]: pendingMainChatNav.artifactId ?? null }));
      }
    }
    if (pendingMainChatNav.composerDraft) {
      setInput(pendingMainChatNav.composerDraft);
      if (pendingMainChatNav.autoSend) {
        pendingAutoSendRef.current = pendingMainChatNav.composerDraft;
      }
    }
    if (pendingMainChatNav.composerAttachments?.length) {
      void (async () => {
        const next: PendingAttachmentItem[] = [];
        for (const attachment of pendingMainChatNav.composerAttachments ?? []) {
          if (attachment.path) {
            try {
              next.push(await buildAttachmentFromPath(attachment.path));
              continue;
            } catch {
              // Fall through to the raw attachment if the local preview cannot be read.
            }
          }
          next.push({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            attachment,
          });
        }
        setPendingAttachments((prev) => [...prev, ...next]);
      })();
    }
    dispatch(sessionsActions.clearPendingMainChatNav());
  }, [pendingMainChatNav, dispatch]);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const displaySessionId =
    activeSession && isMainChatVisibleSession(activeSession, sessionFilter)
      ? activeSessionId
      : null;
  const displaySession = displaySessionId
    ? sessions.find((s) => s.id === displaySessionId)
    : undefined;
  const mobileTaskCards = useMemo(() => displaySessionId === mobileTaskEventsSession.current
    ? projectMobileTaskCards(mobileTaskEvents) : [], [displaySessionId, mobileTaskEvents]);
  const mobileRunningBySession = useMemo(() => {
    const next = { ...isRunning };
    for (const task of mobileTasks) {
      if (task.status === "queued" || task.status === "claimed") next[task.sessionId] = true;
    }
    return next;
  }, [isRunning, mobileTasks]);

  const globalWorkspace = settings?.workspace_root || "";

  const beginDraft = useCallback((workspacePath?: string) => {
    setSessionFilter("chat");
    setIsDraft(true);
    setDraftWorkspace(workspacePath || "");
    setWorkspaceDisplayOverride(null);
    dispatch(sessionsActions.setActiveSession(null));
    setInput("");
    setPendingAttachments([]);
    setSelectedSkills([]);
    setSelectedKoi(null);
    setSendError(null);
    onFocusChat?.();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }, [dispatch, onFocusChat]);

  useEffect(() => {
    if (lastNewChatRequestRef.current === newChatRequest) return;
    lastNewChatRequestRef.current = newChatRequest;
    beginDraft();
  }, [newChatRequest, beginDraft]);

  useEffect(() => {
    if (activeSessionId) setIsDraft(false);
  }, [activeSessionId]);

  // ── Input history navigation (up/down arrows) ──────────────────────────

  // Composer: one-shot attachments/skills per send; Koi persona stays until user clears
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<Skill[]>([]);
  const [selectedKoi, setSelectedKoi] = useState<{ id: string; name: string; icon?: string } | null>(null);
  const [selectedModelOverride, setSelectedModelOverride] = useState<string>("");
  const [composerMenuOpen, setComposerMenuOpen] = useState<null | "workspace" | "koi" | "skill" | "model">(null);
  const reduxSkills = useSelector((state: RootState) => state.skills.skills);
  const installedSkills = useMemo(
    () => composerSelectableSkills(reduxSkills),
    [reduxSkills],
  );
  const [gatewayChannels, setGatewayChannels] = useState<ChannelInfo[]>([]);
  const [gatewayConnecting, setGatewayConnecting] = useState(false);
  const [gatewayDisconnecting, setGatewayDisconnecting] = useState(false);
  const [workspaceDisplayOverride, setWorkspaceDisplayOverride] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [pinnedSessions, setPinnedSessions] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem("harmony-work.pinned-sessions") || "[]");
      return new Set(Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string") : []);
    } catch { return new Set(); }
  });
  useEffect(() => {
    localStorage.setItem("harmony-work.pinned-sessions", JSON.stringify([...pinnedSessions]));
  }, [pinnedSessions]);
  const [projectRemoveTarget, setProjectRemoveTarget] = useState<ChatProject | null>(null);
  const [deletingSession, setDeletingSession] = useState(false);

  useEffect(() => {
    localStorage.setItem(PROJECT_STORAGE_KEY, JSON.stringify(projectDirectories));
  }, [projectDirectories]);

  useEffect(() => {
    if (!projectParentDirectory && globalWorkspace) setProjectParentDirectory(globalWorkspace);
  }, [globalWorkspace, projectParentDirectory]);

  const chatProjects = useMemo(
    () => buildChatProjects({
      sessions,
      defaultWorkspace: globalWorkspace,
      projectDirectories,
      labels: {
        im: t("chat.imProject"),
        unassigned: t("chat.unassignedProject"),
      },
    }),
    [sessions, globalWorkspace, projectDirectories, t],
  );

  const activeProjectId = useMemo(() => {
    if (isDraft) return draftWorkspace ? projectIdForWorkspace(draftWorkspace) : null;
    if (!displaySession) {
      if (sessionFilter === "im") return "system:im";
      if (sessionFilter === "cli") return "system:unassigned";
      return null;
    }
    const kind = classifySession(displaySession);
    if (kind === "im") return "system:im";
    if (kind === "cli") return "system:unassigned";
    const workspace = displaySession.workspace_root || globalWorkspace;
    return projectDirectories.some(
      (directory) => normalizeWorkspacePath(directory) === normalizeWorkspacePath(workspace),
    ) ? projectIdForWorkspace(workspace) : "system:unassigned";
  }, [isDraft, draftWorkspace, displaySession, sessionFilter, globalWorkspace, projectDirectories]);
  // History pagination: capacity starts at CHAT_INITIAL_SIZE, grows by CHAT_LAZY_STEP on each lazy-load
  const CHAT_INITIAL_SIZE = 200;
  const CHAT_LAZY_STEP = 10;
  const WORKBENCH_MIN_WIDTH = 360;
  const CHAT_MAIN_MIN_WIDTH = 420;
  const WORKBENCH_WIDTH_STORAGE_KEY = "harmony-work.workbench-width";
  const [capacity, setCapacity] = useState(CHAT_INITIAL_SIZE);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [permissionRequest, setPermissionRequest] = useState<{
    requestId: string;
    toolName: string;
    toolInput: any;
    description: string;
    allowForSession: boolean;
  } | null>(null);
  const [userInputRequest, setUserInputRequest] = useState<AskUserRequestPayload | null>(null);
  useEffect(() => {
    let active = true;
    const un1 = listen<{ request_id: string; questions: AskUserRequestPayload["questions"]; session_id?: string | null }>(
      "ask_user_request",
      (event) => {
        if (!active) return;
        const targetSid = event.payload.session_id;
        if (targetSid && activeSessionIdRef.current && targetSid !== activeSessionIdRef.current) return;
        setUserInputRequest({
          requestId: event.payload.request_id,
          questions: Array.isArray(event.payload.questions) ? event.payload.questions : [],
        });
        setTimeout(() => scrollToBottom(true), 60);
      },
    );
    const un2 = listen<{ request_id: string }>("ask_user_resolved", (event) => {
      if (!active) return;
      setUserInputRequest((cur) => (cur?.requestId === event.payload.request_id ? null : cur));
    });
    return () => {
      active = false;
      void un1.then((f) => f()).catch(() => {});
      void un2.then((f) => f()).catch(() => {});
    };
  }, []);

  // Pending interactive UI cards from chat_ui (per session; cleared on agent done)
  const [interactiveCardsBySession, setInteractiveCardsBySession] = useState<
    Record<
      string,
      Record<
        string,
        {
          requestId: string;
          uiDefinition: import("./interactiveUi/protocol").UiDefinition;
          submitted?: boolean;
          listenOpen?: boolean;
          wizardStepHint?: number;
        }
      >
    >
  >({});

  // Context debug preview
  type ContextPreviewBlock =
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input: string }
    | { type: "tool_result"; tool_use_id: string; content: string; is_error: boolean; truncated: boolean }
    | { type: "image"; note: string };

  const [contextPreview, setContextPreview] = useState<{
    messages: { role: string; blocks: ContextPreviewBlock[]; tokens: number }[];
    messages_tokens: number;
    total_tokens: number;
    model: string;
    context_budget: number;
    total_input_budget: number;
    request_overhead_tokens: number;
    tool_count: number;
    rolling_summary_version: number;
    total_input_tokens: number;
    total_output_tokens: number;
    last_compacted_at?: string | null;
  } | null>(null);
  const [contextPreviewLoading, setContextPreviewLoading] = useState(false);
  // Track which tool_use/tool_result blocks are expanded (by index key "msgIdx-blockIdx")
  const [expandedBlocks, setExpandedBlocks] = useState<Set<string>>(new Set());
  const toggleBlock = (key: string) => {
    setExpandedBlocks(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const handleShowContextPreview = async () => {
    if (!displaySessionId) return;
    setContextPreviewLoading(true);
    try {
      const preview = await invoke<NonNullable<typeof contextPreview>>("get_context_preview", { sessionId: displaySessionId });
      setContextPreview(preview);
      setExpandedBlocks(new Set());
    } catch (e) {
      alert("Failed to load context preview: " + String(e));
    } finally {
      setContextPreviewLoading(false);
    }
  };

  /** Fire-and-forget seed the context-usage ring from the read-only preview command.
   *  Called on session switch and after `done` so the ring reflects the idle state
   *  of the session even when no agent run is currently streaming events. */
  const seedContextUsage = useCallback((sessionId: string) => {
    invoke<{
      total_tokens: number;
      request_view_tokens?: number;
      idle_indicator_tokens?: number;
      total_input_budget: number;
      rolling_summary_version: number;
      total_input_tokens: number;
      total_output_tokens: number;
    }>("get_context_preview", { sessionId })
      .then((preview) => {
        const trigger = Math.round(preview.total_input_budget * 0.6);
        dispatch(chatActions.setContextUsage({
          sessionId,
          usage: {
            estimatedInputTokens:
              preview.idle_indicator_tokens
              ?? preview.request_view_tokens
              ?? preview.total_tokens,
            totalInputBudget: preview.total_input_budget,
            triggerThreshold: trigger,
            cumulativeInputTokens: preview.total_input_tokens,
            cumulativeOutputTokens: preview.total_output_tokens,
            rollingSummaryVersion: preview.rolling_summary_version,
            autoCompactThreshold: contextUsageRef.current[sessionId]?.autoCompactThreshold ?? 0,
          },
        }));
      })
      .catch(() => { /* silent — ring just stays stale */ });
  }, [dispatch]);

  // Track latest contextUsage by ref so seedContextUsage can preserve auto-compact threshold
  // (which only the agent-run event path knows about).
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesAreaRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const sendButton = useRef<HTMLButtonElement | null>(null);
  const composingInput = useRef(false);
  const firstSendTop = useRef<number | undefined>(undefined);
  const creatingFirstSession = useRef(false);
  useLayoutEffect(() => {
    if (isDraft || firstSendTop.current === undefined) return;
    const previousTop = firstSendTop.current;
    firstSendTop.current = undefined;
    const composer = composerRef.current;
    if (!composer?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const offset = previousTop - composer.getBoundingClientRect().top;
    const animation = composer.animate(
      [{ translate: `0 ${offset}px` }, { translate: "0 0" }],
      { duration: 320, easing: "cubic-bezier(.2,.75,.25,1)" },
    );
    return () => animation.cancel();
  }, [isDraft]);
  const unlistenRef = useRef<UnlistenFn | null>(null);
  const artifactsUnlistenRef = useRef<UnlistenFn | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Whether the user is scrolled near the bottom (so we auto-scroll on new messages)
  const isNearBottomRef = useRef(true);
  // Sync guard during loadMoreHistory (suppress auto-scroll + re-entrancy)
  const loadingMoreRef = useRef(false);
  // Number of DB rows currently loaded from the newest end. This is the real
  // pagination offset for "load more history" and is intentionally decoupled
  // from the store array length: setMessagesWithFrozen collapses a completed
  // agent turn (many DB rows) into a single synthetic bubble, so the store
  // length is much smaller than the number of DB rows actually loaded.
  const loadedDbCountRef = useRef(0);
  /** Restore scrollTop after older messages are prepended and painted. */
  const scrollRestoreRef = useRef<number | null>(null);
  const prevScrollTopRef = useRef(0);
  // Keep a ref to the visible main-chat session so event callbacks always see the latest value
  const activeSessionIdRef = useRef<string | null>(displaySessionId);
  useEffect(() => {
    activeSessionIdRef.current = displaySessionId;
  }, [displaySessionId]);
  // Keep a ref to isImSession so the event callback closure always sees the latest value
  const isImSessionRef = useRef(false);

  // Throttle buffer for text_delta — accumulate deltas and flush every 80ms
  const deltaBufferRef = useRef<Record<string, string>>({});
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const flushBufferedDelta = useCallback((sessionId: string) => {
    const buffered = deltaBufferRef.current[sessionId];
    if (!buffered) return;
    delete deltaBufferRef.current[sessionId];
    dispatch(chatActions.appendDelta({ sessionId, delta: buffered }));
  }, [dispatch]);

  useEffect(() => {
    flushTimerRef.current = setInterval(() => {
      const buffer = deltaBufferRef.current;
      const entries = Object.entries(buffer);
      if (entries.length === 0) return;
      deltaBufferRef.current = {};
      for (const [sid, delta] of entries) {
        if (delta) {
          dispatch(chatActions.appendDelta({ sessionId: sid, delta }));
        }
      }
    }, 80);
    return () => {
      if (flushTimerRef.current) clearInterval(flushTimerRef.current);
    };
  }, [dispatch]);

  const rawMessages = displaySessionId ? messagesBySession[displaySessionId] ?? [] : [];
  const chatInputHistoryScope = displaySessionId ? `chat:${displaySessionId}` : null;

  useEffect(() => {
    if (!chatInputHistoryScope) return;
    const texts = rawMessages
      .filter((m) => m.role === "user" && !m.id.startsWith("optimistic_"))
      .map((m) => m.content);
    seedInputHistory(chatInputHistoryScope, texts);
  }, [chatInputHistoryScope, rawMessages]);

  const interactiveCards = displaySessionId
    ? interactiveCardsBySession[displaySessionId] ?? {}
    : {};

  // Extract historical interactive cards from chat_ui tool calls in persisted messages
  const historicalCards = useMemo(() => {
    const cards: Record<string, { requestId: string; uiDefinition: any; submittedValues: Record<string, unknown> | null; afterMessageId: string }> = {};
    for (let i = 0; i < rawMessages.length; i++) {
      const m = rawMessages[i];
      if (m.role !== "assistant" || !m.tool_calls_json) continue;
      try {
        const calls = JSON.parse(m.tool_calls_json);
        for (const call of Array.isArray(calls) ? calls : []) {
          if (call.name !== "chat_ui") continue;
          const uiDef = call.input?.ui_definition;
          if (!uiDef) continue;
          // Find matching tool result in subsequent messages
          let submittedValues: Record<string, unknown> | null = null;
          for (let j = i + 1; j < rawMessages.length && j <= i + 3; j++) {
            const rm = rawMessages[j];
            if (!rm.tool_results_json) continue;
            try {
              const results = JSON.parse(rm.tool_results_json);
              for (const r of Array.isArray(results) ? results : []) {
                if (r.tool_use_id === call.id && !r.is_error) {
                  try {
                    const marker = "USER_INTERACTIVE_RESPONSE_JSON:";
                    const content = String(r.content ?? "");
                    const jsonText = content.includes(marker)
                      ? content.slice(content.indexOf(marker) + marker.length).split("\n\n")[0]
                      : content.replace(/^User submitted.*?Selections:\n/, "");
                    submittedValues = JSON.parse(jsonText);
                  } catch { /* text result */ }
                }
              }
            } catch { /* ignore parse errors */ }
          }
          cards[call.id] = { requestId: call.id, uiDefinition: uiDef, submittedValues, afterMessageId: m.id };
        }
      } catch { /* ignore parse errors */ }
    }
    return cards;
  }, [rawMessages]);

  // Live cards still waiting for input — skip if the same request is already in message history
  const pendingLiveCards = useMemo(() => {
    return Object.values(interactiveCards).filter((card) => {
      if (card.submitted) return false;
      if (historicalCards[card.requestId]) return false;
      return true;
    });
  }, [interactiveCards, historicalCards]);

  const markInteractiveSubmitted = useCallback((sessionId: string, requestId: string) => {
    setInteractiveCardsBySession((all) => {
      const sessionCards = all[sessionId];
      if (!sessionCards?.[requestId]) return all;
      return {
        ...all,
        [sessionId]: {
          ...sessionCards,
          [requestId]: { ...sessionCards[requestId], submitted: true },
        },
      };
    });
  }, []);

  // Check if a message is a chat_ui tool call or its result (should be rendered as a card, not filtered entirely)
  const chatUiToolCallIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of rawMessages) {
      if (m.role === "assistant" && m.tool_calls_json) {
        try {
          const calls = JSON.parse(m.tool_calls_json);
          for (const c of Array.isArray(calls) ? calls : []) {
            if (c.name === "chat_ui") ids.add(m.id);
          }
        } catch { /* ignore */ }
      }
    }
    return ids;
  }, [rawMessages]);

  const activeMessages = rawMessages
    // Filter out tool-result carrier messages (role=user, no text content, only tool_results_json)
    .filter((m) => !(m.role === "user" && !m.content.trim() && m.tool_results_json))
    // Filter out pure tool-call assistant messages (no text content, only tool_calls_json).
    // Keep assistant messages that have actual text content even if they also have tool_calls_json.
    // BUT keep chat_ui tool calls since they render as interactive cards.
    .filter((m) => !(m.role === "assistant" && !m.content.trim() && m.tool_calls_json && !chatUiToolCallIds.has(m.id)))
    // Filter out duplicate consecutive messages with same role and content
    .filter((m, i, arr) => {
      if (i === 0) return true;
      const prev = arr[i - 1];
      return !(prev.role === m.role && prev.content === m.content);
    })
    // Merge consecutive assistant pure-text messages sharing the same turn_index into
    // a single bubble. History would otherwise render each iteration of a single user
    // turn as its own short bubble, which differs from the live streaming view where
    // all iteration output is accumulated into one bubble.
    .reduce<ChatMessage[]>((acc, msg) => {
      const prev = acc[acc.length - 1];
      const canMerge =
        prev != null &&
        prev.role === "assistant" &&
        msg.role === "assistant" &&
        !chatUiToolCallIds.has(prev.id) &&
        !chatUiToolCallIds.has(msg.id) &&
        prev.turn_index != null &&
        msg.turn_index != null &&
        prev.turn_index === msg.turn_index &&
        prev.content.trim().length > 0 &&
        msg.content.trim().length > 0;
      if (canMerge && prev) {
        acc[acc.length - 1] = {
          ...prev,
          content: `${prev.content.trimEnd()}\n\n${msg.content.trimStart()}`,
        };
      } else {
        acc.push(msg);
      }
      return acc;
    }, []);
  const streamingState: StreamingState | null = displaySessionId ? streaming[displaySessionId] ?? null : null;
  const streamingCurrent = streamingState?.current ?? "";
  const running = displaySessionId ? isRunning[displaySessionId] ?? false : false;
  const activePlan = displaySessionId ? planBySession[displaySessionId] ?? [] : [];
  const executionModel = displaySessionId ? executionBySession[displaySessionId] ?? null : null;
  const [artifactSnapshot, setArtifactSnapshot] = useState<{ sessionId: string; artifacts: SessionArtifact[] }>();
  const activeArtifacts = !isDraft && displaySessionId === artifactSnapshot?.sessionId
    ? artifactSnapshot.artifacts
    : EMPTY_ARTIFACTS;
  const [workbenchOpenBySession, setWorkbenchOpenBySession] = useState<Record<string, boolean>>({});
  const [workbenchWidth, setWorkbenchWidth] = useState(() => {
    const stored = Number(localStorage.getItem(WORKBENCH_WIDTH_STORAGE_KEY));
    return Number.isFinite(stored) && stored >= WORKBENCH_MIN_WIDTH ? stored : 480;
  });
  const chatLayoutRef = useRef<HTMLDivElement | null>(null);
  const workbenchResizeCleanupRef = useRef<(() => void) | null>(null);
  const [focusedArtifactUriBySession, setFocusedArtifactUriBySession] = useState<Record<string, string>>({});
  const [focusedArtifactIdBySession, setFocusedArtifactIdBySession] = useState<Record<string, string | null>>({});
  const [browserTargetBySession, setBrowserTargetBySession] = useState<Record<string, WorkbenchBrowserTarget>>({});
  const [annotationDraftsBySession, setAnnotationDraftsBySession] = useState<Record<string, AnnotationDraftState>>({});
  const [focusedAnnotationId, setFocusedAnnotationId] = useState<string | null>(null);
  const workbenchScope = displaySessionId ?? (isDraft && supportsNativeWorkbenchBrowser() ? "workbench-draft" : null);
  const workbenchOpen = Boolean(workbenchScope && workbenchOpenBySession[workbenchScope]);
  useWindowsWorkbenchWindow(visible && workbenchOpen, workbenchWidth);
  const activeAnnotationDraft = displaySessionId
    ? annotationDraftsBySession[displaySessionId] ?? emptyAnnotationDraft
    : emptyAnnotationDraft;
  const focusedArtifactUri = displaySessionId ? focusedArtifactUriBySession[displaySessionId] ?? null : null;
  const browserTarget = displaySessionId ? browserTargetBySession[displaySessionId] ?? null : null;
  const workbenchArtifacts = useMemo(() => {
    if (!focusedArtifactUri || activeArtifacts.some((artifact) =>
      artifact.uri && localFileKey(artifact.uri) === localFileKey(focusedArtifactUri))) {
      return activeArtifacts;
    }
    const name = uriToNativePath(focusedArtifactUri)
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() || "Harmony Work 成果";
    return [{
      id: `linked-artifact-${focusedArtifactUri}`,
      session_id: displaySessionId ?? "",
      name,
      artifact_type: "file",
      uri: focusedArtifactUri,
      content_summary: "会话中打开的文件",
      source_tool: "chat_link",
      tool_use_id: null,
      metadata_json: null,
      created_at: new Date().toISOString(),
    }, ...activeArtifacts];
  }, [activeArtifacts, displaySessionId, focusedArtifactUri]);
  const openArtifactInWorkbench = useCallback((uri: string) => {
    if (!displaySessionId) return;
    setFocusedArtifactUriBySession((current) => ({ ...current, [displaySessionId]: uri }));
    setWorkbenchOpenBySession((current) => ({ ...current, [displaySessionId]: true }));
  }, [displaySessionId]);
  const openBrowserInWorkbench = useCallback((url: string, title?: string) => {
    if (!displaySessionId) return;
    setBrowserTargetBySession((current) => ({
      ...current,
      [displaySessionId]: { id: `browser-${url}`, title: title || url, url },
    }));
    setWorkbenchOpenBySession((current) => ({ ...current, [displaySessionId]: true }));
  }, [displaySessionId]);
  const [conversationMenu, setConversationMenu] = useState<{
    x: number; y: number; actions: ConversationMenuAction[];
  } | null>(null);
  const closeConversationMenu = useCallback(() => setConversationMenu(null), []);
  useEffect(closeConversationMenu, [displaySessionId, closeConversationMenu]);

  function openMenu(event: React.MouseEvent<HTMLElement>, actions: ConversationMenuAction[]) {
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    setConversationMenu({ x: event.type === "contextmenu" && event.clientX ? event.clientX : bounds.left,
      y: event.type === "contextmenu" && event.clientY ? event.clientY : bounds.bottom, actions });
  }

  const showFileMenu: OpenArtifactMenu = (event, uri, mode) => {
    if (!displaySessionId || !canUseFileMenu(uri)) return;
    const actions = artifactFileActions(displaySessionId, uri, mode, () => openArtifactInWorkbench(uri),
      error => setSendError(String(error)), t);
    if (mode === "context" && !isImSession) actions.push({
      label: t("chat.fileAddToChat"),
      run: () => {
        const path = uriToNativePath(uri);
        setInput(current => current ? `${current}\n\n${path}` : path);
        textareaRef.current?.focus();
      },
    });
    openMenu(event, actions);
  };

  function showConversationMenu(event: React.MouseEvent<HTMLElement>, content: string) {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLElement>("[data-conversation-file], a[href]");
    const file = target?.dataset.conversationFile;
    if (canUseFileMenu(file)) {
      showFileMenu(event, file, "context");
      return;
    }
    const href = target?.getAttribute("href");
    const url = href && /^https?:\/\//i.test(href) ? href : undefined;
    const selection = window.getSelection();
    const selectedText = selection?.anchorNode && selection.focusNode
      && event.currentTarget.contains(selection.anchorNode)
      && event.currentTarget.contains(selection.focusNode) ? selection.toString().trim() : "";
    const value = url || selectedText || stripSendMarkers(content).trim();
    if (!value) return;
    event.preventDefault();
    const actions: ConversationMenuAction[] = [];
    if (url) {
      actions.push(
        { label: "在工具面板打开", run: () => openBrowserInWorkbench(url) },
        { label: "在系统浏览器打开", run: () => { void openPath(url).catch((error) => setSendError(String(error))); } },
      );
    }
    actions.push(
      { label: url ? "复制链接" : "复制", run: () => {
        void navigator.clipboard.writeText(value).catch((error) => setSendError(String(error)));
      } },
    );
    if (!isImSession) actions.push({ label: "添加到对话", run: () => {
      setInput((current) => current ? `${current}\n\n${value}` : value);
      textareaRef.current?.focus();
    } });
    openMenu(event, actions);
  }
  const stopWorkbenchResize = useCallback(() => {
    workbenchResizeCleanupRef.current?.();
    workbenchResizeCleanupRef.current = null;
  }, []);
  const beginWorkbenchResize = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const layout = chatLayoutRef.current;
    if (!layout) return;
    event.preventDefault();
    stopWorkbenchResize();
    const startX = event.clientX;
    const startWidth = workbenchWidth;
    const applyWidth = (clientX: number) => {
      const maxWidth = Math.max(WORKBENCH_MIN_WIDTH, layout.clientWidth - CHAT_MAIN_MIN_WIDTH);
      setWorkbenchWidth(Math.round(Math.min(maxWidth, Math.max(
        WORKBENCH_MIN_WIDTH,
        startWidth - (clientX - startX),
      ))));
    };
    const onMove = (moveEvent: PointerEvent) => applyWidth(moveEvent.clientX);
    const onUp = () => stopWorkbenchResize();
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    workbenchResizeCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [CHAT_MAIN_MIN_WIDTH, WORKBENCH_MIN_WIDTH, stopWorkbenchResize, workbenchWidth]);
  useEffect(() => {
    localStorage.setItem(WORKBENCH_WIDTH_STORAGE_KEY, String(workbenchWidth));
  }, [WORKBENCH_WIDTH_STORAGE_KEY, workbenchWidth]);
  useEffect(() => () => stopWorkbenchResize(), [stopWorkbenchResize]);
  const stageAnnotation = useCallback((annotation: WorkbenchAnnotation) => {
    setAnnotationDraftsBySession((current) => ({
      ...current,
      [annotation.sessionId]: addAnnotation(
        current[annotation.sessionId] ?? emptyAnnotationDraft,
        annotation,
      ),
    }));
    setFocusedAnnotationId(null);
  }, []);
  const discardAnnotation = useCallback((annotationId: string) => {
    if (!displaySessionId) return;
    setAnnotationDraftsBySession((current) => ({
      ...current,
      [displaySessionId]: removeAnnotation(
        current[displaySessionId] ?? emptyAnnotationDraft,
        annotationId,
      ),
    }));
    setFocusedAnnotationId((current) => current === annotationId ? null : current);
  }, [displaySessionId]);

  useEffect(() => {
    setFocusedAnnotationId(null);
  }, [displaySessionId]);
  const latestRealUserMessageIndex = activeMessages.reduce(
    (latest, message, index) =>
      message.role === "user" && !message.tool_results_json ? index : latest,
    -1,
  );
  const executionTimelineInsertIndex = executionModel
    ? Math.max(0, latestRealUserMessageIndex + 1)
    : -1;
  const executionTimelineNode = executionModel && displaySessionId ? (
    <ExecutionTimeline
      model={executionModel}
      onToggleStep={(stepId) =>
        dispatch(chatActions.toggleExecutionStep({ sessionId: displaySessionId, stepId }))
      }
    />
  ) : null;

  // Plan resume dialog: shown when user sends a message while unfinished todos exist
  const [planResumeDialog, setPlanResumeDialog] = useState<{
    pendingContent: string;
    pendingAttachments: PendingAttachmentItem[];
    pendingSkills: Skill[];
    pendingKoi: { id: string; name: string; icon?: string } | null;
  } | null>(null);
  const prevRunningRef = useRef(false);
  useEffect(() => {
    // When a run finishes (true → false), automatically re-focus the chat
    // input so the user can keep typing without an extra mouse click.
    if (!running && prevRunningRef.current) {
      // The textarea is briefly `disabled` while running; defer one tick so
      // the browser re-enables it before we focus.
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
    prevRunningRef.current = running;
  }, [running]);
  const activeSessionKind = classifySession(displaySession);
  const isImSession = activeSessionKind === "im";
  const [sharedTurnBusy, setSharedTurnBusy] = useState(false);
  const [sharedTurnLabel, setSharedTurnLabel] = useState("");
  useEffect(() => {
    if (displaySession?.source !== "mobile" || !displaySessionId) {
      setSharedTurnBusy(false);
      setSharedTurnLabel("");
      return;
    }
    let cancelled = false;
    const sessionId = displaySessionId;
    setSharedTurnBusy(true);
    setSharedTurnLabel("正在确认双端会话状态…");
    const refresh = async () => {
      try {
        const result = await invoke<{ turn: { id: string } | null }>("mobile_bridge_active_turn", { sessionId });
        if (cancelled) return;
        setSharedTurnBusy(!!result.turn);
        setSharedTurnLabel(result.turn ? "另一端正在处理这段会话，完成后可继续发送" : "");
      } catch {
        if (cancelled) return;
        setSharedTurnBusy(true);
        setSharedTurnLabel("双端连接暂不可用，恢复后可继续发送");
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    const listener = listen("mobile_bridge_updated", () => void refresh());
    return () => { cancelled = true; window.clearInterval(timer); void listener.then(unlisten => unlisten()); };
  }, [displaySession?.source, displaySessionId]);
  isImSessionRef.current = isImSession;

  useEffect(() => {
    setWorkspaceDisplayOverride(null);
  }, [displaySessionId, displaySession?.workspace_root, settings?.workspace_root]);

  // Load messages when the active session ID changes.
  // Also sync running state from DB to fix stale state if im_session_done was missed.
  useEffect(() => {
    if (!displaySessionId) {
      setHistoryReadySessionId(null);
      return;
    }
    let cancelled = false;
    setHistoryReadySessionId(null);
    setCapacity(CHAT_INITIAL_SIZE);
    setUnreadCount(0);
    scrollRestoreRef.current = null;
    loadingMoreRef.current = false;
    setLoadingMoreHistory(false);
    prevLastChatIdRef.current = null;
    isNearBottomRef.current = true;
    setArtifactSnapshot(undefined);

    const load = async () => {
      try {
        const [messages, { sessions: fresh }, artifacts, executionHistory] = await Promise.all([
          sessionsApi.getMessages(displaySessionId, CHAT_INITIAL_SIZE, 0),
          sessionsApi.list(),
          artifactsApi.list(displaySessionId),
          chatApi.getExecutionHistory(displaySessionId),
        ]);
        if (cancelled) return;
        setArtifactSnapshot({ sessionId: displaySessionId, artifacts });
        seedContextUsage(displaySessionId);
        // Use setMessagesWithFrozen: if a frozenBubble exists for this session (set during
        // a recent agent run), it is preserved as a single collapsed bubble. For sessions
        // with no frozenBubble (old history, other sessions), it falls back to plain setMessages.
        // Do NOT auto-reconstruct frozenBubble from DB here — that would collapse all history.
        dispatch(chatActions.setMessagesWithFrozen({ sessionId: displaySessionId, messages }));
        // Track the real DB-row offset (raw count fetched), not the possibly-collapsed store length.
        loadedDbCountRef.current = messages.length;
        const s = fresh.find((x) => x.id === displaySessionId);
        const restored = reconstructPersistedTaskPanels(messages);
        dispatch(chatActions.restoreTaskPanels({
          sessionId: displaySessionId,
          toolSteps: restored.toolSteps,
          planItems: restored.planItems,
          turnDone: s?.status !== "running",
        }));
        dispatch(chatActions.restoreExecutionHistory({
          sessionId: displaySessionId,
          records: executionHistory,
        }));
        setHasMoreHistory(messages.length >= CHAT_INITIAL_SIZE);
        // Correct stale running state from DB
        if (s && s.status !== "running") {
          dispatch(chatActions.setRunning({ sessionId: displaySessionId, running: false }));
          dispatch(sessionsActions.updateSessionStatus({ id: displaySessionId, status: s.status || "idle" }));
          dispatch(chatActions.clearStreaming(displaySessionId));
        }
      } catch (e) {
        console.error('[Chat] failed to load messages on session switch:', e);
      } finally {
        if (!cancelled) setHistoryReadySessionId(displaySessionId);
      }
    };
    load();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displaySessionId, dispatch]);

  useEffect(() => {
    if (displaySession?.source !== "mobile" || !displaySessionId) return;
    let cancelled = false;
    const sessionId = displaySessionId;
    let generation = 0;
    const refresh = async () => {
      const current = ++generation;
      try {
        const messages = await sessionsApi.getMessages(sessionId, CHAT_INITIAL_SIZE, 0);
        if (!cancelled && current === generation) dispatch(chatActions.setMessagesWithFrozen({ sessionId, messages }));
      } catch { /* The last local snapshot remains readable while offline. */ }
    };
    const listener = listen("mobile_bridge_updated", () => void refresh());
    const timer = window.setInterval(() => void refresh(), 3_000);
    const onForeground = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", onForeground);
    document.addEventListener("visibilitychange", onForeground);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onForeground);
      document.removeEventListener("visibilitychange", onForeground);
      void listener.then(unlisten => unlisten());
    };
  }, [displaySession?.source, displaySessionId, dispatch]);

  useEffect(() => {
    if (displaySession?.source !== "mobile" || !displaySessionId) {
      mobileTaskEventsSession.current = null;
      setMobileTaskEvents([]);
      setMobileAttachments([]);
      return;
    }
    let cancelled = false;
    const sessionId = displaySessionId;
    mobileTaskEventsSession.current = sessionId;
    let events: MobileTaskEvent[] = [];
    let cursor = 0;
    let loading = false;
    setMobileTaskEvents([]);
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        for (;;) {
          const page = await invoke<{ events: MobileTaskEvent[] }>("mobile_bridge_task_events", { sessionId, afterSeq: cursor });
          if (cancelled || !page.events.length) break;
          const merged = mergeMobileTaskEvents(events, page.events, cursor);
          events = merged.events;
          cursor = merged.afterSeq;
          setMobileTaskEvents(events);
          if (page.events.length < 100) break;
        }
      } catch { /* Retry from the same cursor when the coordinator returns. */ }
      finally { loading = false; }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3_000);
    const taskListener = listen("mobile_task_changed", () => void refresh());
    const bridgeListener = listen("mobile_bridge_updated", () => void refresh());
    const onForeground = () => { if (!document.hidden) void refresh(); };
    window.addEventListener("focus", onForeground);
    document.addEventListener("visibilitychange", onForeground);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onForeground);
      document.removeEventListener("visibilitychange", onForeground);
      void taskListener.then(unlisten => unlisten());
      void bridgeListener.then(unlisten => unlisten());
    };
  }, [displaySession?.source, displaySessionId]);

  useEffect(() => {
    if (displaySession?.source !== "mobile" || !displaySessionId) return;
    let cancelled = false;
    const sessionId = displaySessionId;
    const refresh = () => {
      void invoke<{ attachments: MobileSharedAttachment[] }>("mobile_bridge_attachments", { sessionId })
        .then(result => { if (!cancelled) setMobileAttachments(result.attachments); })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 3_000);
    const listener = listen("mobile_bridge_updated", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      void listener.then(unlisten => unlisten());
    };
  }, [displaySession?.source, displaySessionId]);

  useEffect(() => {
    if (!sessions.some(session => session.source === "mobile")) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const result = await invoke<{ tasks: Array<{ id: string; sessionId: string; status: string; result: string | null }> }>("mobile_bridge_tasks");
        if (!cancelled) setMobileTasks(result.tasks);
      } catch { /* The previous task status remains visible while offline. */ }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3_000);
    const taskListener = listen("mobile_task_changed", () => void refresh());
    const bridgeListener = listen("mobile_bridge_updated", () => void refresh());
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      void taskListener.then(unlisten => unlisten());
      void bridgeListener.then(unlisten => unlisten());
    };
  }, [sessions.some(session => session.source === "mobile")]);

  useEffect(() => {
    if (artifactsUnlistenRef.current) {
      artifactsUnlistenRef.current();
      artifactsUnlistenRef.current = null;
    }
    if (!displaySessionId) return;

    let cancelled = false;
    const sessionId = displaySessionId;
    artifactsApi.onUpdated(sessionId, () => {
      artifactsApi.list(sessionId)
        .then((artifacts) => {
          if (!cancelled) setArtifactSnapshot({ sessionId, artifacts });
        })
        .catch(() => {});
    })
      .then((unlisten) => {
        if (cancelled) {
          unlisten();
        } else {
          artifactsUnlistenRef.current = unlisten;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (artifactsUnlistenRef.current) {
        artifactsUnlistenRef.current();
        artifactsUnlistenRef.current = null;
      }
    };
  }, [displaySessionId]);

  // Load CHAT_LAZY_STEP older messages (incremental prepend), triggered by scrolling to top
  const loadMoreHistory = useCallback(() => {
    if (!displaySessionId || loadingMoreRef.current) return;
    const el = messagesAreaRef.current;
    const prevScrollHeight = el ? el.scrollHeight : 0;
    // Use the real DB-row offset, not the store length: a collapsed agent turn
    // makes the store much shorter than the rows already loaded, which would
    // otherwise re-request rows inside the loaded window and never reach older history.
    const offset = loadedDbCountRef.current;
    loadingMoreRef.current = true;
    setLoadingMoreHistory(true);
    scrollRestoreRef.current = prevScrollHeight;
    sessionsApi.getMessages(displaySessionId, CHAT_LAZY_STEP, offset).then((older) => {
      if (older.length > 0) {
        // Advance the DB offset past every row we just consumed (including any that
        // happen to already be displayed), so the next page continues strictly older.
        loadedDbCountRef.current = offset + older.length;
        const existingIds = new Set((messagesBySession[displaySessionId] ?? []).map((m) => m.id));
        const newOnes = older.filter((m) => !existingIds.has(m.id));
        setHasMoreHistory(older.length === CHAT_LAZY_STEP);
        if (newOnes.length > 0) {
          dispatch(chatActions.prependChatMessages({ sessionId: displaySessionId, messages: older }));
          setCapacity((c) => c + newOnes.length);
          // Scroll position is restored by the layout effect once the prepend paints.
        } else {
          // This page was entirely already-displayed rows. The store length is
          // unchanged, so the scroll-restore layout effect won't fire — release
          // the guards here so the next scroll-up can fetch the next older page.
          scrollRestoreRef.current = null;
          loadingMoreRef.current = false;
          setLoadingMoreHistory(false);
        }
      } else {
        setHasMoreHistory(false);
        scrollRestoreRef.current = null;
        loadingMoreRef.current = false;
        setLoadingMoreHistory(false);
      }
    }).catch(() => {
      scrollRestoreRef.current = null;
      loadingMoreRef.current = false;
      setLoadingMoreHistory(false);
    });
  }, [displaySessionId, messagesBySession, dispatch]);

  // Restore scroll after prepend is committed to the DOM (avoids locking scrollTop at 0)
  useLayoutEffect(() => {
    if (scrollRestoreRef.current == null) return;
    const el = messagesAreaRef.current;
    if (!el) return;
    const prevScrollHeight = scrollRestoreRef.current;
    scrollRestoreRef.current = null;
    el.scrollTop = Math.max(0, el.scrollHeight - prevScrollHeight);
    loadingMoreRef.current = false;
    setLoadingMoreHistory(false);
  }, [rawMessages.length]);

  // When the list is shorter than the viewport, wheel scroll cannot hit the top — keep loading until scrollable or exhausted
  useEffect(() => {
    if (!displaySessionId || !hasMoreHistory || loadingMoreRef.current || loadingMoreHistory) return;
    const el = messagesAreaRef.current;
    if (!el) return;
    if (el.scrollHeight - el.clientHeight > 8) return;
    loadMoreHistory();
  }, [displaySessionId, hasMoreHistory, rawMessages.length, loadingMoreHistory, loadMoreHistory]);

  // When the filter changes, switch to the first visible session if the current
  // active session is not visible under the new filter.
  // We use refs for sessions/activeSessionId to avoid re-running on every session
  // list update (which would kick the user out of IM sessions not yet in the list).
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeSessionIdForFilterRef = useRef(activeSessionId);
  activeSessionIdForFilterRef.current = activeSessionId;
  useEffect(() => {
    if (isDraft) return;
    const currentSessions = sessionsRef.current;
    const currentActiveId = activeSessionIdForFilterRef.current;
    const visibleSessions = currentSessions.filter((x) =>
      isMainChatVisibleSession(x, sessionFilter),
    );
    const s = currentActiveId ? currentSessions.find((x) => x.id === currentActiveId) : null;
    if (s && visibleSessions.some((x) => x.id === s.id)) return;
    dispatch(sessionsActions.setActiveSession(pickMainChatActiveSession(currentSessions, sessionFilter)));
  }, [sessionFilter, dispatch, isDraft]);

  // Heartbeat / pool coordination sessions are internal — never keep them as the
  // main Chat active session (sidebar hides them but messages would still load).
  useEffect(() => {
    if (isDraft) return;
    if (!activeSessionId) return;
    const current = sessions.find((s) => s.id === activeSessionId);
    if (!current || isMainChatVisibleSession(current, sessionFilter)) return;
    dispatch(sessionsActions.setActiveSession(pickMainChatActiveSession(sessions, sessionFilter)));
  }, [sessions, activeSessionId, sessionFilter, dispatch, isDraft]);

  // Subscribe to agent events for the visible main-chat session only (not heartbeat / pool internal).
  useEffect(() => {
    if (!displaySessionId) return;

    // Cleanup previous listener synchronously before registering the new one
    if (unlistenRef.current) {
      unlistenRef.current();
      unlistenRef.current = null;
    }

    let cancelled = false;

    // The session id this listener is bound to — used for session-scoped operations
    // like freezeStreaming and getMessages on done, which must target THIS session,
    // not whatever session happens to be active when the event fires.
    const boundSessionId = displaySessionId;
    setListenerReadySessionId(null);
    console.log('[Chat] registering event listener for session:', boundSessionId);
    chatApi.onEvent(displaySessionId, (event: AgentEventType) => {
      console.log('[Chat] received event:', event.type, 'for session:', boundSessionId);
      // Every listener is session-scoped. Keep background events attached to that
      // session even when the user switches conversations while a turn is running.
      const sid = boundSessionId;
      dispatch(chatActions.applyExecutionEvent({ sessionId: boundSessionId, event }));
      switch (event.type) {
        case "run_status":
          dispatch(chatActions.setRunStatus({
            sessionId: sid,
            status: { iteration: event.iteration, phase: event.phase, detail: event.detail },
          }));
          break;
        case "text_segment_start":
          // Flush any buffered delta before starting a new segment
          flushBufferedDelta(sid);
          // Mark segment boundary — current text stays visible, new deltas will append
          dispatch(chatActions.startNewSegment(sid));
          break;
        case "text_delta":
          // Buffer delta for throttled flush (80ms interval)
          deltaBufferRef.current[sid] = (deltaBufferRef.current[sid] ?? "") + event.delta;
          break;
        case "context_usage":
          dispatch(chatActions.setContextUsage({
            sessionId: sid,
            usage: {
              estimatedInputTokens: event.estimated_input_tokens,
              totalInputBudget: event.total_input_budget,
              triggerThreshold: event.trigger_threshold,
              cumulativeInputTokens: event.cumulative_input_tokens,
              cumulativeOutputTokens: event.cumulative_output_tokens,
              rollingSummaryVersion: event.rolling_summary_version,
              autoCompactThreshold: event.auto_compact_threshold,
              layeredBreakdown: event.layered_breakdown,
            },
          }));
          break;
        case "tool_start":
          dispatch(chatActions.addToolStep({ sessionId: sid, id: event.id, name: event.name, input: event.input }));
          break;
        case "tool_end":
          // Mark the step as completed — it stays visible for the user to review
          dispatch(chatActions.completeToolStep({
            sessionId: sid,
            id: event.id,
            result: event.result,
            isError: event.is_error ?? false,
          }));
          break;
        case "plan_update":
          dispatch(chatActions.setPlan({ sessionId: sid, items: event.items }));
          break;
        case "permission_request":
          setPermissionRequest({
            requestId: event.request_id,
            toolName: event.tool_name,
            toolInput: event.tool_input,
            description: event.description,
            allowForSession: event.allow_for_session ?? false,
          });
          break;
        case "permission_resolved":
          setPermissionRequest((current) => current?.requestId === event.request_id ? null : current);
          break;
        case "user_input_request":
          setUserInputRequest({
            requestId: event.request_id,
            questions: Array.isArray(event.questions) ? event.questions : [],
          });
          if (activeSessionIdRef.current === boundSessionId) {
            setTimeout(() => scrollToBottom(true), 60);
          }
          break;
        case "user_input_resolved":
          setUserInputRequest((current) => current?.requestId === event.request_id ? null : current);
          break;
        case "turn_steered":
          if (activeSessionIdRef.current === boundSessionId) {
            setTimeout(() => scrollToBottom(true), 40);
          }
          break;
        case "interactive_ui":
          setInteractiveCardsBySession((all) => ({
            ...all,
            [boundSessionId]: {
              ...(all[boundSessionId] ?? {}),
              [event.request_id]: {
                requestId: event.request_id,
                uiDefinition: event.ui_definition as import("./interactiveUi/protocol").UiDefinition,
                listenOpen: false,
              },
            },
          }));
          if (activeSessionIdRef.current === boundSessionId) {
            setTimeout(() => scrollToBottom(true), 50);
          }
          break;
        case "interactive_ui_patch": {
          const patch = event.patch as UiPatch;
          setInteractiveCardsBySession((all) => {
            const sessionCards = all[boundSessionId];
            const card = sessionCards?.[event.request_id];
            if (!card) return all;
            return {
              ...all,
              [boundSessionId]: {
                ...sessionCards,
                [event.request_id]: {
                  ...card,
                  uiDefinition: applyUiPatch(card.uiDefinition, patch),
                  listenOpen: patch.reopen_submit === true ? true : card.listenOpen,
                  wizardStepHint: patch.wizard_step ?? card.wizardStepHint,
                },
              },
            };
          });
          if (activeSessionIdRef.current === boundSessionId) {
            setTimeout(() => scrollToBottom(true), 50);
          }
          break;
        }
        case "interactive_ui_listen":
          setInteractiveCardsBySession((all) => {
            const sessionCards = all[boundSessionId];
            const card = sessionCards?.[event.request_id];
            if (!card) return all;
            return {
              ...all,
              [boundSessionId]: {
                ...sessionCards,
                [event.request_id]: { ...card, listenOpen: true },
              },
            };
          });
          break;
        case "done":
          setUserInputRequest(null);
          // Use boundSessionId (the session this listener was registered for) so that
          // freezeStreaming and getMessages always target the correct session, even if
          // the user switched to a different session while the agent was running.
          console.log('[Chat] agent done event, boundSid=', boundSessionId);
          setPermissionRequest(null);
          setInteractiveCardsBySession((all) => ({
            ...all,
            [boundSessionId]: {},
          }));
          flushBufferedDelta(boundSessionId);
          dispatch(chatActions.setRunning({ sessionId: boundSessionId, running: false }));
          dispatch(sessionsActions.updateSessionStatus({ id: boundSessionId, status: "idle" }));
          dispatch(chatActions.freezeStreaming(boundSessionId));
          dispatch(chatActions.removeOptimisticMessages(boundSessionId));
          setAnnotationDraftsBySession((current) => {
            if (current[boundSessionId]?.sendState !== "sending") return current;
            const next = { ...current };
            delete next[boundSessionId];
            return next;
          });
          setFocusedAnnotationId(null);
          // Keep the last live ContextUsage snapshot after a run finishes.
          // During a run the ring shows "the request we just sent / were about
          // to send"; seeding from get_context_preview here would immediately
          // switch semantics to "the next recovered turn from DB", which can
          // jump upward right after the final summary is persisted.
          // We only reseed from preview on session switch / resume.
          sessionsApi.getMessages(boundSessionId, CHAT_INITIAL_SIZE).then((messages) => {
            console.log('[Chat] done: reloaded', messages.length, 'messages for', boundSessionId);
            dispatch(chatActions.setMessagesWithFrozen({ sessionId: boundSessionId, messages }));
            // Re-anchor the pagination offset to the freshly fetched newest window,
            // since this reload replaces the loaded window (and collapses the last turn).
            if (activeSessionIdRef.current === boundSessionId) {
              loadedDbCountRef.current = messages.length;
            }
            const restored = reconstructPersistedTaskPanels(messages);
            dispatch(chatActions.restoreTaskPanels({
              sessionId: boundSessionId,
              toolSteps: restored.toolSteps,
              planItems: restored.planItems,
              turnDone: true,
            }));
          }).catch(() => {});
          artifactsApi.list(boundSessionId)
            .then((artifacts) => {
              if (activeSessionIdRef.current === boundSessionId) {
                setArtifactSnapshot({ sessionId: boundSessionId, artifacts });
              }
            })
            .catch(() => {});
          // Surface the files this turn changed so the user can Undo All.
          journalApi.listChanges(boundSessionId)
            .then((changes) => {
              setReviewBySession((all) => ({ ...all, [boundSessionId]: changes }));
            })
            .catch(() => {});
          break;
        case "cancelled":
          setPermissionRequest(null);
          setInteractiveCardsBySession((all) => ({
            ...all,
            [boundSessionId]: {},
          }));
          flushBufferedDelta(boundSessionId);
          dispatch(chatActions.setRunning({ sessionId: boundSessionId, running: false }));
          dispatch(sessionsActions.updateSessionStatus({ id: boundSessionId, status: "idle" }));
          dispatch(chatActions.clearStreaming(boundSessionId));
          dispatch(chatActions.removeOptimisticMessages(boundSessionId));
          setAnnotationDraftsBySession((current) => {
            const draft = current[boundSessionId];
            if (draft?.sendState !== "sending") return current;
            return {
              ...current,
              [boundSessionId]: markAnnotationSendFailed(draft),
            };
          });
          break;
        case "fish_progress":
          dispatch(chatActions.updateFishProgress({
            sessionId: sid,
            fishId: event.fish_id,
            fishName: event.fish_name,
            iteration: event.iteration,
            toolName: event.tool_name,
            status: event.status,
            textDelta: (event as { type: "fish_progress"; fish_id: string; fish_name: string; iteration: number; tool_name: string | null; status: string; text_delta?: string }).text_delta,
          }));
          break;
        case "error":
          // Also use boundSessionId for error — clears running state for the correct session.
          flushBufferedDelta(boundSessionId);
          dispatch(chatActions.setRunning({ sessionId: boundSessionId, running: false }));
          dispatch(sessionsActions.updateSessionStatus({ id: boundSessionId, status: "idle" }));
          dispatch(chatActions.clearStreaming(boundSessionId));
          setSendError((event as { type: "error"; message: string }).message ?? "Unknown error");
          setAnnotationDraftsBySession((current) => {
            const draft = current[boundSessionId];
            if (draft?.sendState !== "sending") return current;
            return {
              ...current,
              [boundSessionId]: markAnnotationSendFailed(draft),
            };
          });
          break;
      }
    }).then((unlisten) => {
      if (cancelled) {
        // Effect already cleaned up before the promise resolved — unlisten immediately
        unlisten();
      } else {
        unlistenRef.current = unlisten;
        setListenerReadySessionId(boundSessionId);
      }
    });

    return () => {
      cancelled = true;
      if (unlistenRef.current) {
        unlistenRef.current();
        unlistenRef.current = null;
      }
    };
  }, [displaySessionId, dispatch, flushBufferedDelta]);

  // Track whether user is near the bottom (bottom 10%) and trigger lazy-load on scroll to top
  useEffect(() => {
    const el = messagesAreaRef.current;
    if (!el) return;
    const onScroll = () => {
      const scrollable = el.scrollHeight - el.clientHeight;
      isNearBottomRef.current = scrollable <= 0 || el.scrollTop >= scrollable * 0.9;
      if (isNearBottomRef.current) setUnreadCount(0);
      const scrollingUp = el.scrollTop < prevScrollTopRef.current;
      prevScrollTopRef.current = el.scrollTop;
      // Trigger lazy-load when user scrolls up near the top (not while stuck at 0 after restore)
      if (
        scrollingUp &&
        el.scrollTop < 60 &&
        hasMoreHistory &&
        !loadingMoreRef.current
      ) {
        loadMoreHistory();
      }
    };
    prevScrollTopRef.current = el.scrollTop;
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [hasMoreHistory, loadMoreHistory, displaySessionId]);

  // Scroll the messages area to the bottom without affecting parent containers.
  // scrollIntoView() bubbles up and can cause the whole window to jump in Tauri WebView;
  // directly setting scrollTop on the container avoids that.
  const scrollToBottom = useCallback((smooth = true) => {
    const el = messagesAreaRef.current;
    if (!el) return;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  useLayoutEffect(() => {
    const messages = messagesAreaRef.current;
    const composer = composerRef.current;
    if (!messages || !composer) return;
    const main = composer.parentElement;
    if (!main) return;
    const updateClearance = () => {
      const clearance = main.clientHeight - composer.offsetTop + 24;
      messages.style.setProperty("--composer-clearance", `${Math.ceil(clearance)}px`);
      if (isNearBottomRef.current) messages.scrollTop = messages.scrollHeight;
    };
    const observer = new ResizeObserver(updateClearance);
    observer.observe(composer);
    observer.observe(main);
    updateClearance();
    return () => {
      observer.disconnect();
      messages.style.removeProperty("--composer-clearance");
    };
  }, [displaySessionId, isImSession, isDraft]);

  // Detect real-time appends (tail id changed), apply FIFO trim, auto-scroll or show unread badge
  const prevLastChatIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (loadingMoreRef.current || rawMessages.length === 0) return;
    const lastId = rawMessages[rawMessages.length - 1].id;
    const isAppend = lastId !== prevLastChatIdRef.current && prevLastChatIdRef.current !== null;
    prevLastChatIdRef.current = lastId;
    if (!isAppend) {
      // Still auto-scroll for streaming updates (streamingCurrent changes)
      if (isNearBottomRef.current) {
        scrollToBottom();
      }
      return;
    }
    // FIFO trim: evict oldest messages beyond current capacity
    if (displaySessionId && rawMessages.length > capacity) {
      dispatch(chatActions.trimChatMessages({ sessionId: displaySessionId, capacity }));
      setHasMoreHistory(true);
      // After trim the oldest loaded row sits at `capacity` from the newest end,
      // so the next "load more" must continue paginating from there.
      if (loadedDbCountRef.current > capacity) {
        loadedDbCountRef.current = capacity;
      }
    }
    if (isNearBottomRef.current) {
      scrollToBottom();
      setUnreadCount(0);
    } else {
      setUnreadCount((n) => n + 1);
    }
  }, [rawMessages, streamingCurrent, capacity, displaySessionId, dispatch, scrollToBottom]);

  // Refresh the full session list when opening Pond CLI so assistant / headless
  // sessions created outside the main chat flow appear in the sidebar.
  useEffect(() => {
    if (sessionFilter !== "cli") return;
    sessionsApi
      .list(200, 0)
      .then(({ sessions: fresh }) => dispatch(sessionsActions.setSessions(fresh)))
      .catch(() => {});
  }, [sessionFilter, dispatch]);

  // Load gateway status on mount and when switching to IM filter
  useEffect(() => {
    gatewayApi.list().then((r) => setGatewayChannels(r.channels)).catch(() => setGatewayChannels([]));
  }, [sessionFilter]);

  useEffect(() => {
    const refreshSkills = () => {
      skillsApi.list()
        .then((r) => dispatch(skillsActions.setSkills(r.skills)))
        .catch(() => dispatch(skillsActions.setSkills([])));
    };
    refreshSkills();
    const unlistenSkills = listen("skills_changed", refreshSkills);
    return () => { unlistenSkills.then((fn) => fn()).catch(() => {}); };
  }, [dispatch]);

  useEffect(() => {
    const unlisten = listen<{ channels: ChannelInfo[] }>("gateway_channels_updated", (event) => {
      setGatewayChannels(event.payload.channels ?? []);
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  // (activeFishIds removed — session filtering no longer depends on Fish activation state)

  const handleGatewayConnect = useCallback(async () => {
    setGatewayConnecting(true);
    try {
      const r = await Promise.race([
        gatewayApi.connect(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(t("settings.channelTimeout"))), 20000)),
      ]);
      setGatewayChannels(r.channels);
    } catch {
      // ignore, user can retry
    } finally {
      setGatewayConnecting(false);
    }
  }, [t]);

  const handleGatewayDisconnect = useCallback(async () => {
    setGatewayDisconnecting(true);
    try {
      await gatewayApi.disconnect();
      setGatewayChannels([]);
    } catch {
      // ignore
    } finally {
      setGatewayDisconnecting(false);
    }
  }, []);

  const handleDeleteSession = useCallback(async (sessionId: string) => {
    try {
      await sessionsApi.delete(sessionId);
      dispatch(sessionsActions.removeSession(sessionId));
      if (activeSessionId === sessionId) {
        const remaining = sessions.filter((s) => {
          if (s.id === sessionId) return false;
          if (isInternalSession(s)) return false;
          return classifySession(s) === sessionFilter;
        });
        dispatch(sessionsActions.setActiveSession(remaining.length > 0 ? remaining[0].id : null));
      }
    } catch (e) {
      setSendError(t("chat.failedDelete", { error: String(e) }));
    }
  }, [activeSessionId, sessions, sessionFilter, dispatch, t]);

  const requestDeleteSession = useCallback((e: React.MouseEvent, sessionId: string, title: string) => {
    e.stopPropagation();
    setDeleteTarget({ id: sessionId, title });
  }, []);

  function showSessionMenu(event: React.MouseEvent<HTMLElement>, session: Session, project: ChatProject) {
    const title = session.title || t("chat.defaultTitle");
    const busy =
      isRunning[session.id] === true ||
      (isRunning[session.id] === undefined && session.status === "running");
    const pinned = pinnedSessions.has(session.id);
    const destinations: ConversationMenuAction[] = chatProjects.filter(item => item.kind === "workspace" && item.path && item.id !== project.id)
      .map(item => ({ label: item.name, icon: FolderOpen, run: () => { void moveSession(item.path); } }));
    if (project.kind === "workspace" && !projectDirectories.some(path =>
      normalizeWorkspacePath(path) === normalizeWorkspacePath(globalWorkspace))) {
      destinations.push({ label: t("chat.unassignedProject"), run: () => { void moveSession(null); } });
    }
    async function moveSession(path: string | null) {
      try {
        await sessionsApi.setWorkspace(session.id, path);
        dispatch(sessionsActions.updateSessionWorkspace({ id: session.id, workspace_root: path }));
        if (session.id === displaySessionId) setWorkspaceDisplayOverride(null);
      } catch (error) { setSendError(String(error)); }
    }
    const actions: ConversationMenuAction[] = [
      { label: t("chat.sessionRename"), icon: Pencil, run: () => { setRenameError(""); setRenameTarget({ id: session.id, title }); } },
      { label: t(pinned ? "chat.sessionUnpin" : "chat.sessionPin"), icon: pinned ? PinOff : Pin, run: () =>
        setPinnedSessions(previous => { const next = new Set(previous); if (pinned) next.delete(session.id); else next.add(session.id); return next; }) },
      { label: t("chat.sessionMarkUnread"), icon: Mail, disabled: busy, run: () => dispatch(chatActions.setSessionOutcome({ sessionId: session.id, outcome: "unread" })) },
    ];
    if (classifySession(session) === "chat") actions.push({
      label: t("chat.sessionMove"), icon: FolderInput, disabled: busy || destinations.length === 0, items: destinations,
    });
    actions.push(
      { label: t("chat.sessionCopyTitle"), icon: ClipboardCopy, run: () => { void navigator.clipboard.writeText(title).catch(error => setSendError(String(error))); } },
      { label: t("chat.deleteChat"), icon: Trash2, danger: true, disabled: busy, run: () => setDeleteTarget({ id: session.id, title }) },
    );
    openMenu(event, actions);
  }

  async function confirmRenameSession(event: React.FormEvent) {
    event.preventDefault();
    const title = renameTarget?.title.trim();
    if (!renameTarget || !title || renaming) return;
    setRenaming(true);
    setRenameError("");
    try {
      await sessionsApi.rename(renameTarget.id, title);
      dispatch(sessionsActions.updateSessionTitle({ id: renameTarget.id, title }));
      setRenameTarget(null);
    } catch (error) {
      setRenameError(String(error));
    } finally {
      setRenaming(false);
    }
  }

  const confirmDeleteSession = useCallback(async () => {
    if (!deleteTarget) return;
    try {
      setDeletingSession(true);
      await handleDeleteSession(deleteTarget.id);
      setDeleteTarget(null);
    } finally {
      setDeletingSession(false);
    }
  }, [deleteTarget, handleDeleteSession]);

  const appendAttachment = useCallback((item: PendingAttachmentItem) => {
    setPendingAttachments((prev) => [...prev, item]);
  }, []);

  const handleAttach = useCallback(async () => {
    try {
      const selected = await openFileDialog({
        multiple: true,
        filters: [
          { name: t("chat.attachImages"), extensions: ["png", "jpg", "jpeg", "gif", "webp"] },
          { name: t("chat.attachFiles"), extensions: ["pdf", "txt", "md", "csv", "json", "ts", "tsx", "js", "jsx", "py", "rs", "go", "java", "c", "cpp", "h", "yaml", "toml", "xml", "html", "css"] },
          { name: t("chat.attachAll"), extensions: ["*"] },
        ],
      });
      if (!selected) return;

      const paths = Array.isArray(selected) ? selected : [selected];
      for (const filePath of paths) {
        const item = await buildAttachmentFromPath(filePath as string);
        appendAttachment(item);
      }
    } catch (e) {
      console.error("attach error:", e);
    }
  }, [t, appendAttachment]);

  const removeAttachment = useCallback((id: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== id));
  }, []);

  const clearPendingComposer = useCallback(() => {
    setPendingAttachments([]);
    setSelectedSkills([]);
  }, []);

  const addSkill = useCallback((skillId: string) => {
    if (skillId === "__install__") {
      onNavigateTab?.("skills");
      return;
    }
    const skill = installedSkills.find((s) => s.id === skillId);
    if (!skill) return;
    setSelectedSkills((prev) =>
      prev.some((s) => s.id === skill.id) ? prev : [...prev, skill],
    );
  }, [installedSkills, onNavigateTab]);

  const removeSkill = useCallback((skillId: string) => {
    setSelectedSkills((prev) => prev.filter((s) => s.id !== skillId));
  }, []);

  const defaultModelItemId = useMemo(() => {
    const currentSettings = settings as Settings | null;
    const configured = (currentSettings?.model || currentSettings?.enabled_models?.[0] || "").trim();
    return configured ? `current::${configured}` : "";
  }, [settings]);

  const modelMenuItems = useMemo((): ComposerMenuItem[] => {
    const rows: ComposerMenuItem[] = [];
    const currentSettings = settings as Settings | null;
    if (!currentSettings) return rows;
    const activeId = selectedModelOverride || defaultModelItemId;
    const addModel = (id: string, model: string, labelPrefix?: string) => {
      const m = model.trim();
      if (!m) return;
      const itemId = `${id}::${m}`;
      if (rows.some((row) => row.id === itemId)) return;
      rows.push({
        id: itemId,
        label: labelPrefix ? `${labelPrefix} · ${m}` : m,
        selected: activeId === itemId,
      });
    };
    const globalModels = Array.from(new Set([
      currentSettings.model,
      ...(currentSettings.enabled_models ?? []),
    ].filter(Boolean) as string[]));
    if (mainChatCapability(currentSettings.provider).selectable) globalModels.forEach((m) => addModel("current", m));
    for (const p of currentSettings.llm_providers ?? []) {
      if (!mainChatCapability(p.provider).selectable) continue;
      const models = [p.model, ...(p.enabled_models ?? [])].filter(Boolean) as string[];
      models.forEach((m) => addModel(`named:${p.id}`, m, p.label || p.id));
    }
    if (rows.length > 0 && !rows.some((row) => row.selected)) {
      rows[0] = { ...rows[0], selected: true };
    }
    return rows;
  }, [settings, selectedModelOverride, defaultModelItemId]);

  const selectedModelLabel = useMemo(() => {
    const activeId = selectedModelOverride || defaultModelItemId;
    const matched = modelMenuItems.find((item) => item.id === activeId) ?? modelMenuItems[0];
    if (matched?.label) return matched.label;
    const configured = ((settings as Settings | null)?.model || "").trim();
    if (configured) return configured;
    if (selectedModelOverride) return selectedModelOverride.split("::").pop() ?? selectedModelOverride;
    return "Model";
  }, [modelMenuItems, selectedModelOverride, defaultModelItemId, settings]);

  const skillMenuItems = useMemo((): ComposerMenuItem[] => {
    const selectedIds = new Set(selectedSkills.map((s) => s.id));
    const rows: ComposerMenuItem[] = [
      { id: "__install__", label: t("chat.installSkill"), icon: "➕", action: true },
    ];
    for (const s of installedSkills) {
      rows.push({
        id: s.id,
        label: s.name,
        icon: s.icon || "⚡",
        selected: selectedIds.has(s.id),
      });
    }
    return rows;
  }, [installedSkills, selectedSkills, t]);

  const handleSkillMenuSelect = useCallback((skillId: string) => {
    if (skillId === "__install__") {
      setComposerMenuOpen(null);
      onNavigateTab?.("skills");
      return;
    }
    addSkill(skillId);
  }, [addSkill, onNavigateTab]);

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageItems: DataTransferItem[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        imageItems.push(items[i]);
      }
    }
    if (imageItems.length === 0) return;
    e.preventDefault();
    try {
      for (const item of imageItems) {
        const blob = item.getAsFile();
        if (!blob) continue;
        const ext = blob.type.split("/")[1]?.split("+")[0] || "png";
        const pending = await buildAttachmentFromBlob(blob, `paste-${Date.now()}.${ext}`);
        appendAttachment(pending);
      }
    } catch (err) {
      console.error("paste image error:", err);
    }
  }, [appendAttachment]);

  // ── Workspace selector ──────────────────────────────────────────────────
  // The effective workspace for the active session:
  //   session.workspace_root > settings.workspace_root > ""
  const effectiveWorkspace = isDraft
    ? draftWorkspace || globalWorkspace
    : displaySession?.workspace_root || globalWorkspace;
  const displayedWorkspace = workspaceDisplayOverride ?? effectiveWorkspace;
  const hasSessionWorkspace = isDraft
    ? normalizeWorkspacePath(displayedWorkspace) !== normalizeWorkspacePath(globalWorkspace)
    : workspaceDisplayOverride !== null || Boolean(displaySession?.workspace_root);

  const registerProjectDirectory = useCallback((path: string) => {
    setProjectDirectories((current) => current.some(
      (directory) => normalizeWorkspacePath(directory) === normalizeWorkspacePath(path),
    ) ? current : [...current, path]);
  }, []);

  const applyWorkspace = useCallback(async (dirPath: string) => {
    if (isDraft || !displaySessionId) {
      setDraftWorkspace(dirPath);
      setWorkspaceDisplayOverride(dirPath);
      return;
    }
    await sessionsApi.setWorkspace(displaySessionId, dirPath);
    dispatch(sessionsActions.updateSessionWorkspace({ id: displaySessionId, workspace_root: dirPath }));
    setWorkspaceDisplayOverride(dirPath);
  }, [isDraft, displaySessionId, dispatch]);

  const handleWorkspaceBrowse = useCallback(async () => {
    try {
      const selected = await openFileDialog({ directory: true, title: t("chat.workspaceBrowseTitle") });
      if (!selected) return;
      const dirPath = selected as string;
      await applyWorkspace(dirPath);
      registerProjectDirectory(dirPath);
    } catch (e) {
      setWorkspaceDisplayOverride(null);
      console.error("workspace browse error:", e);
    }
  }, [applyWorkspace, registerProjectDirectory, t]);

  const handleWorkspaceReset = useCallback(async () => {
    try {
      setWorkspaceDisplayOverride(null);
      if (isDraft || !displaySessionId) {
        setDraftWorkspace("");
        return;
      }
      await sessionsApi.setWorkspace(displaySessionId, null);
      dispatch(sessionsActions.updateSessionWorkspace({
        id: displaySessionId,
        workspace_root: null,
      }));
    } catch (e) {
      console.error("workspace reset error:", e);
    }
  }, [isDraft, displaySessionId, dispatch]);

  const workspaceTriggerLabel = useMemo(() => {
    return projectNameFromPath(displayedWorkspace, t("chat.unassignedProject"));
  }, [displayedWorkspace, t]);

  const workspaceMenuItems = useMemo((): ComposerMenuItem[] => {
    const rows: ComposerMenuItem[] = chatProjects
      .filter((project) => project.kind === "workspace" && project.path)
      .map((project) => ({
        id: `__project__:${project.id}`,
        label: project.name,
        icon: <FolderOpen size={14} strokeWidth={1.8} />,
        selected: normalizeWorkspacePath(project.path!) === normalizeWorkspacePath(displayedWorkspace),
      }));
    rows.push(
      { id: "__create__", label: t("chat.createProject"), icon: IS_MACOS ? <Plus size={14} strokeWidth={1.8} /> : "+", action: true },
      { id: "__browse__", label: t("chat.workspaceBrowse"), icon: <FolderOpen size={14} strokeWidth={1.8} />, action: true },
    );
    if (hasSessionWorkspace) {
      rows.push({ id: "__reset__", label: t("chat.workspaceReset"), icon: IS_MACOS ? <RotateCcw size={14} strokeWidth={1.8} /> : "↩", action: true });
    }
    return rows;
  }, [chatProjects, displayedWorkspace, hasSessionWorkspace, t]);

  const handleWorkspaceMenuSelect = useCallback(async (id: string) => {
    setComposerMenuOpen(null);
    if (id.startsWith("__project__:")) {
      const projectId = id.slice("__project__:".length);
      const project = chatProjects.find((item) => item.id === projectId);
      if (project?.path) await applyWorkspace(project.path);
    } else if (id === "__create__") {
      setProjectName("");
      setProjectParentDirectory(globalWorkspace);
      setProjectCreateError(null);
      setProjectDialogOpen(true);
    } else if (id === "__browse__") await handleWorkspaceBrowse();
    else if (id === "__reset__") await handleWorkspaceReset();
  }, [chatProjects, applyWorkspace, handleWorkspaceBrowse, handleWorkspaceReset]);

  const chooseProjectParentDirectory = useCallback(async () => {
    const selected = await openFileDialog({ directory: true, title: t("chat.projectLocationBrowse") });
    if (selected && typeof selected === "string") setProjectParentDirectory(selected);
  }, [t]);

  const addExistingProjectDirectory = useCallback(async () => {
    setProjectCreating(true);
    setProjectCreateError(null);
    try {
      const selected = await openFileDialog({ directory: true, title: t("chat.projectExistingBrowse") });
      if (!selected || typeof selected !== "string") return;
      beginDraft(selected);
      registerProjectDirectory(selected);
      setProjectDialogOpen(false);
    } catch (error) {
      setProjectCreateError(t("chat.projectCreateFailed", { error: String(error) }));
    } finally {
      setProjectCreating(false);
    }
  }, [registerProjectDirectory, beginDraft, t]);

  const createProject = useCallback(async () => {
    const name = projectName.trim();
    const parentDirectory = projectParentDirectory.trim();
    if (!parentDirectory) {
      setProjectCreateError(t("chat.projectRootMissing"));
      return;
    }
    if (!name || name === "." || name === ".." || /[<>:"/\\|?*]/.test(name)) {
      setProjectCreateError(t("chat.projectNameInvalid"));
      return;
    }
    const path = joinWorkspacePath(parentDirectory, name);
    setProjectCreating(true);
    setProjectCreateError(null);
    try {
      const exists = projectDirectories.some(
        (directory) => normalizeWorkspacePath(directory) === normalizeWorkspacePath(path),
      );
      if (!exists) await ideApi.fileAction(path, "create_dir");
      registerProjectDirectory(path);
      setProjectDialogOpen(false);
      beginDraft(path);
    } catch (error) {
      setProjectCreateError(t("chat.projectCreateFailed", { error: String(error) }));
    } finally {
      setProjectCreating(false);
    }
  }, [projectName, projectParentDirectory, projectDirectories, registerProjectDirectory, beginDraft, t]);

  // ── File drag-and-drop ───────────────────────────────────────────────────
  // Native Tauri events preserve Windows paths and grant temporary read scope
  // for the files the user deliberately drops into this window.
  const [isDragging, setIsDragging] = useState(false);

  const processDroppedFile = useCallback(async (filePath: string) => {
    const filename = filePath.split(/[\\/]/).pop() ?? filePath;
    try {
      appendAttachment(await buildAttachmentFromPath(filePath));
    } catch (error) {
      // Preserve the user-selected native path even when a preview cannot be read.
      console.error("native drop attachment read error:", error);
      appendAttachment({
        id: `att_${Date.now()}_${filename}`,
        attachment: {
          media_type: isImageFilename(filename) ? "image/*" : "application/octet-stream",
          path: filePath,
          filename,
        },
      });
    }
  }, [appendAttachment]);

  const processBrowserDroppedFiles = useCallback(async (files: File[]) => {
    for (const file of files) {
      try {
        appendAttachment(await buildAttachmentFromBlob(file, file.name));
      } catch (error) {
        console.error("browser drop attachment error:", error);
      }
    }
  }, [appendAttachment]);

  // Refs keep the event subscription stable while session state changes.
  const activeSessionIdRef2 = useRef(displaySessionId);
  useEffect(() => { activeSessionIdRef2.current = displaySessionId; }, [displaySessionId]);
  const isImSessionRef2 = useRef(isImSession);
  useEffect(() => { isImSessionRef2.current = isImSession; }, [isImSession]);
  const runningRef2 = useRef(running);
  useEffect(() => { runningRef2.current = running; }, [running]);
  const isDraftRef = useRef(isDraft);
  useEffect(() => { isDraftRef.current = isDraft; }, [isDraft]);

  useEffect(() => {
    let unlistenEnter: UnlistenFn | null = null;
    let unlistenLeave: UnlistenFn | null = null;
    let unlistenDrop: UnlistenFn | null = null;

    const setup = async () => {
      unlistenEnter = await listen<{ paths: string[] }>("tauri://drag-enter", () => {
        if ((activeSessionIdRef2.current || isDraftRef.current)
          && !isImSessionRef2.current
          && !runningRef2.current) {
          setIsDragging(true);
        }
      });
      unlistenLeave = await listen("tauri://drag-leave", () => setIsDragging(false));
      unlistenDrop = await listen<{ paths: string[] }>("tauri://drag-drop", async (event) => {
        setIsDragging(false);
        if ((!activeSessionIdRef2.current && !isDraftRef.current)
          || isImSessionRef2.current
          || runningRef2.current) return;
        for (const filePath of event.payload.paths ?? []) {
          await processDroppedFile(filePath);
        }
      });
    };

    void setup();
    return () => {
      unlistenEnter?.();
      unlistenLeave?.();
      unlistenDrop?.();
    };
  }, [processDroppedFile]);

  const handleComposerDragEnter = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes("Files") && !isImSession && !running) {
      event.preventDefault();
      setIsDragging(true);
    }
  }, [isImSession, running]);

  const handleComposerDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (event.dataTransfer.types.includes("Files") && !isImSession && !running) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }
  }, [isImSession, running]);

  const handleComposerDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);
  }, []);

  const handleComposerDrop = useCallback(async (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.files.length || isImSession || running) return;
    event.preventDefault();
    setIsDragging(false);
    await processBrowserDroppedFiles(Array.from(event.dataTransfer.files));
  }, [isImSession, processBrowserDroppedFiles, running]);

  // Core send logic, called after plan-resume decision is made.
  // clearPlan=true: clear existing plan before this turn (default / new task)
  // clearPlan=false: keep existing plan (user chose to continue previous tasks)
  const doSend = useCallback(async (
    content: string,
    attachments: PendingAttachmentItem[],
    skills: Skill[],
    koi: { id: string; name: string; icon?: string } | null,
    clearPlan: boolean,
    targetSessionId = displaySessionId,
  ) => {
    if (!targetSessionId) return;

    if (content.trim()) {
      pushInputHistory(`chat:${targetSessionId}`, content);
    }

    dispatch(chatActions.clearToolSteps(targetSessionId));
    if (clearPlan) dispatch(chatActions.clearPlan(targetSessionId));
    dispatch(chatActions.clearStreaming(targetSessionId));
    setReviewBySession((all) => {
      if (!all[targetSessionId]) return all;
      const next = { ...all };
      delete next[targetSessionId];
      return next;
    });
    dispatch(chatActions.clearFrozenBubble(targetSessionId));

    const currentMessages = messagesBySession[targetSessionId] ?? [];
    if (currentMessages.length === 0) {
      const raw = (
        content ||
        attachments[0]?.attachment.filename ||
        skills[0]?.name ||
        koi?.name ||
        ""
      ).replace(/\s+/g, " ").trim();
      const title = raw.length > 30 ? raw.slice(0, 30) + "…" : raw;
      if (title) {
        sessionsApi.rename(targetSessionId, title).catch(() => {});
        dispatch(sessionsActions.updateSessionTitle({ id: targetSessionId, title }));
      }
    }

    const hints: string[] = [];
    if (koi) hints.push(`${koi.icon} ${koi.name}`);
    for (const s of skills) hints.push(`${s.icon || "⚡"} ${s.name}`);
    for (const a of attachments) {
      hints.push(`📎 ${a.attachment.filename ?? a.attachment.path ?? t("chat.attachment")}`);
    }
    const displayContent = hints.length
      ? content
        ? `${content}\n${hints.join("\n")}`
        : hints.join("\n")
      : content;
    const commentContexts = (annotationDraftsBySession[targetSessionId]?.items ?? [])
      .map(toCommentContext);

    dispatch(chatActions.appendMessage({
      sessionId: targetSessionId,
      message: {
        id: `optimistic_${Date.now()}`,
        session_id: targetSessionId,
        role: "user",
        content: displayContent,
        created_at: new Date().toISOString(),
        context_json: attachments.length ? JSON.stringify({
          annotations: commentContexts,
          attachments: attachments.filter(item => item.attachment.path).map(item => ({
            path: item.attachment.path,
            name: item.attachment.filename,
            mediaType: item.attachment.media_type,
          })),
        }) : commentContexts.length ? JSON.stringify(commentContexts) : null,
      },
    }));

    dispatch(chatActions.setRunning({ sessionId: targetSessionId, running: true }));

    if (commentContexts.length > 0) {
      setAnnotationDraftsBySession((current) => ({
        ...current,
        [targetSessionId]: markAnnotationSending(
          current[targetSessionId] ?? emptyAnnotationDraft,
        ),
      }));
    }

    try {
      await chatApi.send(targetSessionId, content, {
        attachments: attachments.map((a) => a.attachment),
        explicitSkills: skills.map((s) => s.id),
        personaKoiId: koi?.id,
        modelOverride: selectedModelOverride || undefined,
        commentContexts,
        clearPlan,
      });
    } catch (e) {
      console.error('[Chat] send error:', e);
      dispatch(chatActions.setRunning({ sessionId: targetSessionId, running: false }));
      dispatch(chatActions.clearStreaming(targetSessionId));
      if (commentContexts.length > 0) {
        setAnnotationDraftsBySession((current) => ({
          ...current,
          [targetSessionId]: markAnnotationSendFailed(
            current[targetSessionId] ?? emptyAnnotationDraft,
          ),
        }));
      }
      setSendError(`${e}`);
    }
  }, [displaySessionId, messagesBySession, dispatch, t, selectedModelOverride, annotationDraftsBySession]);

  const canSend = Boolean(
    input.trim() ||
    pendingAttachments.length ||
    selectedSkills.length ||
    selectedKoi ||
    activeAnnotationDraft.items.length,
  );

  const handleSend = useCallback(async () => {
    if (running && displaySessionId && input.trim()) {
      const steerText = input.trim();
      setInput("");
      setSendError(null);
      dispatch(
        chatActions.appendMessage({
          sessionId: displaySessionId,
          message: {
            id: `steer-${Date.now()}`,
            session_id: displaySessionId,
            role: "user",
            content: `[插话引导] ${steerText}`,
            created_at: new Date().toISOString(),
          },
        }),
      );
      try {
        const accepted = await chatApi.steer(displaySessionId, steerText);
        if (accepted) {
          setTimeout(() => scrollToBottom(true), 30);
          return;
        }
      } catch (error) {
        setSendError(`插话发送失败：${String(error)}`);
        return;
      }
      // Turn completed right as user steered — smoothly send as next turn
      await doSend(steerText, [], [], null, false, displaySessionId);
      return;
    }
    if (!canSend || running || sharedTurnBusy || creatingFirstSession.current) return;

    const content = input.trim() || (activeAnnotationDraft.items.length > 0 ? t("chat.annotationDefaultPrompt") : "");
    setInput("");
    setSendError(null);
    const pending = pendingAttachments;
    const skills = selectedSkills;
    const koi = selectedKoi;
    clearPendingComposer();

    let targetSessionId = displaySessionId;
    if (!targetSessionId) {
      creatingFirstSession.current = true;
      let createdSessionId: string | null = null;
      try {
        const session = await sessionsApi.create(t("chat.newChat"));
        createdSessionId = session.id;
        const workspace = draftWorkspace;
        if (workspace) {
          await sessionsApi.setWorkspace(session.id, workspace);
          session.workspace_root = workspace;
        }
        firstSendTop.current = composerRef.current?.getBoundingClientRect().top;
        dispatch(sessionsActions.addSession(session));
        dispatch(sessionsActions.setActiveSession(session.id));
        setSessionFilter("chat");
        setIsDraft(false);
        setQueuedFirstSend({
          sessionId: session.id,
          content,
          attachments: pending,
          skills,
          koi,
        });
        return;
      } catch (error) {
        if (createdSessionId) await sessionsApi.delete(createdSessionId).catch(() => {});
        setInput(content);
        setPendingAttachments(pending);
        setSelectedSkills(skills);
        setSelectedKoi(koi);
        setSendError(t("chat.failedCreate", { error: String(error) }));
        return;
      } finally {
        creatingFirstSession.current = false;
      }
    }

    const unfinished = activePlan.filter(
      (item) => item.status === "pending" || item.status === "in_progress"
    );
    if (unfinished.length > 0) {
      setPlanResumeDialog({
        pendingContent: content,
        pendingAttachments: pending,
        pendingSkills: skills,
        pendingKoi: koi,
      });
      return;
    }

    await doSend(content, pending, skills, koi, true, targetSessionId);
  }, [canSend, input, pendingAttachments, selectedSkills, selectedKoi, displaySessionId, running, sharedTurnBusy, activePlan, doSend, clearPendingComposer, draftWorkspace, globalWorkspace, dispatch, t, activeAnnotationDraft.items.length]);

  // The event listener for a newly created session is registered by an earlier
  // effect in this component. Sending from this later effect prevents losing
  // the first streamed events between session creation and React commit.
  useEffect(() => {
    if (
      !queuedFirstSend
      || displaySessionId !== queuedFirstSend.sessionId
      || listenerReadySessionId !== queuedFirstSend.sessionId
      || historyReadySessionId !== queuedFirstSend.sessionId
      || running
    ) return;
    const queued = queuedFirstSend;
    setQueuedFirstSend(null);
    void doSend(
      queued.content,
      queued.attachments,
      queued.skills,
      queued.koi,
      true,
      queued.sessionId,
    );
  }, [queuedFirstSend, displaySessionId, listenerReadySessionId, historyReadySessionId, running, doSend]);

  useEffect(() => {
    const draft = pendingAutoSendRef.current;
    if (!draft || running) return;
    pendingAutoSendRef.current = null;
    void (async () => {
      let targetSessionId = displaySessionId;
      if (!targetSessionId) {
        let createdSessionId: string | null = null;
        try {
          const session = await sessionsApi.create(t("chat.newChat"));
          createdSessionId = session.id;
          const workspace = draftWorkspace;
          if (workspace) {
            await sessionsApi.setWorkspace(session.id, workspace);
            session.workspace_root = workspace;
          }
          dispatch(sessionsActions.addSession(session));
          dispatch(sessionsActions.setActiveSession(session.id));
          setSessionFilter("chat");
          setIsDraft(false);
          setQueuedFirstSend({ sessionId: session.id, content: draft, attachments: [], skills: [], koi: null });
        } catch (error) {
          if (createdSessionId) await sessionsApi.delete(createdSessionId).catch(() => {});
          setInput(draft);
          setSendError(t("chat.failedCreate", { error: String(error) }));
        }
      } else {
        setInput("");
        void doSend(draft, [], [], null, true, targetSessionId);
      }
    })();
  }, [displaySessionId, running, doSend, draftWorkspace, globalWorkspace, dispatch, t]);

  const handleCancel = useCallback(() => {
    if (displaySessionId) {
      void chatApi.cancel(displaySessionId).catch(error => setSendError(`停止任务失败：${String(error)}`));
    }
  }, [displaySessionId]);

  const reviewChanges = displaySessionId ? reviewBySession[displaySessionId] ?? [] : [];

  const dismissReview = useCallback((sessionId: string) => {
    setReviewBySession((all) => {
      if (!all[sessionId]) return all;
      const next = { ...all };
      delete next[sessionId];
      return next;
    });
  }, []);

  const handleUndoReview = useCallback(async () => {
    if (!displaySessionId || undoingReview) return;
    setUndoingReview(true);
    try {
      await journalApi.undoLast(displaySessionId);
      dismissReview(displaySessionId);
    } catch (e) {
      setSendError(`${t("chat.reviewUndoFailed")}: ${e}`);
    } finally {
      setUndoingReview(false);
    }
  }, [displaySessionId, undoingReview, dismissReview, t]);

  const handleKeepReview = useCallback(() => {
    if (displaySessionId) dismissReview(displaySessionId);
  }, [displaySessionId, dismissReview]);

  const handlePermissionResponse = useCallback(async (approved: boolean, forSession = false) => {
    if (!permissionRequest) return;
    try {
      await invoke("respond_permission", {
        requestId: permissionRequest.requestId,
        approved,
        forSession,
      });
      setPermissionRequest(null);
    } catch (e) {
      setSendError(`Permission response failed: ${e}`);
    }
  }, [permissionRequest]);

  const nativePermissionDialog = useMacNativeDialog({
    open: permissionRequest !== null, loading: false,
    title: t("chat.permissionTitle"),
    message: permissionRequest?.description ?? "",
    detail: permissionRequest ? `${permissionRequest.toolName}\n${JSON.stringify(permissionRequest.toolInput, null, 2)}` : "",
    confirmLabel: t("chat.permissionAllow"),
    cancelLabel: t("chat.permissionDeny"),
    extraLabel: permissionRequest?.allowForSession ? t("chat.permissionAllowSession") : undefined,
    onConfirm: () => void handlePermissionResponse(true),
    onCancel: () => void handlePermissionResponse(false),
    onExtra: () => void handlePermissionResponse(true, true),
  });

  const sendPendingPlanMessage = (clearPlan: boolean) => {
    if (!planResumeDialog) return;
    const { pendingContent, pendingAttachments, pendingSkills, pendingKoi } = planResumeDialog;
    setPlanResumeDialog(null);
    void doSend(pendingContent, pendingAttachments, pendingSkills, pendingKoi, clearPlan);
  };
  const nativePlanResumeDialog = useMacNativeDialog({
    open: planResumeDialog !== null,
    loading: false,
    title: t("chat.planResumeTitle"),
    message: t("chat.planResumeMessage", {
      count: activePlan.filter(i => i.status === "pending" || i.status === "in_progress").length,
    }),
    confirmLabel: t("chat.planResumeContinue"),
    cancelLabel: t("chat.planResumeCancelSend"),
    extraLabel: t("chat.planResumeClear"),
    onConfirm: () => sendPendingPlanMessage(false),
    onExtra: () => sendPendingPlanMessage(true),
    onCancel: () => setPlanResumeDialog(null),
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const shortcut = composerShortcut(e.nativeEvent, composingInput.current);
    if (shortcut === "ime") return;
    if (shortcut === "send") {
      e.preventDefault();
      if (chatInputHistoryScope) resetInputHistoryNav(chatInputHistoryScope);
      pulsePortalButton(sendButton.current);
      handleSend();
      return;
    }

    if (chatInputHistoryScope && handleInputHistoryKeyDown(e, chatInputHistoryScope, setInput)) {
      return;
    }
  };

  const kindLabel = (kind: SessionKind) =>
    kind === "chat" ? t("chat.filterChat") : kind === "im" ? t("chat.filterIM") : t("chat.filterCli");

  // IM channel quick-connect controls, surfaced in the IM session list footer.
  const imConnectFooter = (
    <div className="session-picker-im-connect">
      {gatewayChannels.length > 0 && (
        <div className="session-picker-im-channels">
          {gatewayChannels.map((ch) => (
            <div key={ch.name} className="session-picker-im-channel">
              <span className="session-picker-im-channel-name">{ch.name}</span>
              <span
                className="session-picker-im-channel-dot"
                style={{
                  color:
                    ch.status === "Connected"
                      ? "#28a745"
                      : ch.status === "Connecting"
                        ? "#ffc107"
                        : "var(--text-muted)",
                }}
              >
                {ch.status === "Connected" ? "●" : ch.status === "Connecting" ? "◌" : "○"}
              </span>
            </div>
          ))}
        </div>
      )}
      {(() => {
        const hasConnected = gatewayChannels.some(
          (ch) => ch.status === "Connected" || ch.status === "Connecting",
        );
        return (
          <div className="session-picker-im-actions">
            <button
              className="btn btn-primary"
              onClick={handleGatewayConnect}
              disabled={gatewayConnecting || gatewayDisconnecting}
            >
              {gatewayConnecting
                ? t("common.connecting")
                : hasConnected
                  ? t("settings.reconnectChannels")
                  : t("settings.connectChannels")}
            </button>
            <button
              className="btn"
              onClick={handleGatewayDisconnect}
              disabled={gatewayDisconnecting || gatewayConnecting || !hasConnected}
            >
              {gatewayDisconnecting ? t("common.disconnecting") : t("settings.disconnectAll")}
            </button>
          </div>
        );
      })()}
    </div>
  );

  const liveCanvasRevealRef = useRef<{ sessionId: string | null; running: boolean; count: number }>({
    sessionId: null,
    running: false,
    count: 0,
  });

  useEffect(() => {
    const prev = liveCanvasRevealRef.current;
    const currentCount = activeArtifacts.length;
    if (
      displaySessionId &&
      prev.sessionId === displaySessionId &&
      prev.running &&
      !running &&
      currentCount > prev.count &&
      workbenchScope &&
      typeof window !== "undefined" &&
      window.innerWidth >= 1180
    ) {
      setWorkbenchOpenBySession((current) => ({ ...current, [workbenchScope]: true }));
    }
    liveCanvasRevealRef.current = { sessionId: displaySessionId ?? null, running, count: currentCount };
  }, [displaySessionId, running, activeArtifacts.length, workbenchScope]);

  const sessionRail = sidebarHost
    ? createPortal(
        <GlobalSessionRail
          collapsed={sidebarCollapsed}
          projects={chatProjects}
          activeProjectId={activeProjectId}
          activeSessionId={displaySessionId}
          runningBySession={mobileRunningBySession}
          outcomesBySession={sessionOutcomes}
          labels={{
            projects: t("chat.projects"),
            createProject: t("chat.createProject"),
            emptyProject: t("chat.projectEmpty"),
            removeProject: t("chat.removeProject"),
          }}
          onProjectSelect={(project) => {
            if (project.kind === "workspace" && project.path) {
              beginDraft(project.path);
            } else {
              const firstSession = project.sessions[0];
              setIsDraft(false);
              setSessionFilter(firstSession ? classifySession(firstSession) : project.kind === "im" ? "im" : "chat");
              dispatch(sessionsActions.setActiveSession(firstSession?.id ?? null));
            }
            onFocusChat?.();
          }}
          onSelect={(id) => {
            const selected = sessions.find((session) => session.id === id);
            setSessionFilter(classifySession(selected));
            setIsDraft(false);
            dispatch(sessionsActions.setActiveSession(id));
            dispatch(chatActions.setSessionOutcome({ sessionId: id, outcome: null }));
            onFocusChat?.();
          }}
          onDelete={requestDeleteSession}
          onSessionMenu={showSessionMenu}
          pinned={pinnedSessions}
          onRemoveProject={setProjectRemoveTarget}
          onCreateProject={() => {
            setProjectName("");
            setProjectParentDirectory(globalWorkspace);
            setProjectCreateError(null);
            setProjectDialogOpen(true);
          }}
          t={t}
          imFooter={imConnectFooter}
        />,
        sidebarHost,
      )
    : null;

  return (
    <>
      {sessionRail}
      {conversationMenu && <ConversationContextMenu key={`${conversationMenu.x}:${conversationMenu.y}`} {...conversationMenu} onClose={closeConversationMenu} />}
      <div
        ref={chatLayoutRef}
        className={`chat-layout${workbenchOpen ? " workbench-open" : ""}`}
      >
      {/* Main chat area */}
      <div className={`chat-main ${isDraft ? "is-draft" : ""}`}>
        <div className="chat-topbar">
          <div className="chat-topbar-current">
            <span>{kindLabel(sessionFilter)}</span>
            {displaySession && <strong>{displaySession.title?.replace(/^Piscis CLI/, "小亨 CLI") ?? t("chat.defaultTitle")}</strong>}
          </div>
          <div className="spatial-topbar-meta">
            {!isDraft && displayedWorkspace && (
              <span className="spatial-workspace-pill" title={displayedWorkspace}>
                <FolderOpen size={12} strokeWidth={1.8} aria-hidden="true" />
                <span>{displayedWorkspace.split(/[\\/]/).filter(Boolean).pop() || displayedWorkspace}</span>
              </span>
            )}
            {workbenchScope && (
              <button
                type="button"
                className={`chat-workbench-toggle portal-lit${workbenchOpen ? " active" : ""}`}
                aria-expanded={workbenchOpen}
                onClick={() => setWorkbenchOpenBySession((current) => ({
                  ...current,
                  [workbenchScope]: !workbenchOpen,
                }))}
                aria-label={workbenchOpen ? t("chat.workbenchClose") : t("chat.workbenchOpen")}
                title={workbenchOpen ? t("chat.workbenchClose") : t("chat.workbenchOpen")}
              >
                <PanelRightOpen size={16} strokeWidth={1.8} />
                {activeArtifacts.length > 0 && (
                  <span className="spatial-canvas-badge">{activeArtifacts.length}</span>
                )}
              </button>
            )}
          </div>
        </div>

        {isDragging && !isImSession && (
          <div className="drag-overlay">
            <div className="drag-overlay-text">📎 {t("chat.dropFiles")}</div>
          </div>
        )}
        {(displaySessionId || isDraft) ? (
          <>
            {displaySessionId ? (
              <>
            {sendError && (
              <div className="error-banner" role="alert">
                <span>{sendError}</span>
                <button className="error-dismiss" onClick={() => setSendError(null)}>✕</button>
              </div>
            )}
            {infoNotice && (
              <div className="info-banner" role="status">
                <span>{infoNotice}</span>
                <button className="info-dismiss" onClick={() => setInfoNotice(null)}>✕</button>
              </div>
            )}

            <div className="messages-area" ref={messagesAreaRef}>
              {hasMoreHistory && (
                <button
                  type="button"
                  className="chat-load-more-history"
                  disabled={loadingMoreHistory}
                  onClick={() => loadMoreHistory()}
                >
                  {loadingMoreHistory ? t("common.loading") : t("chat.loadMoreHistory")}
                </button>
              )}
              {(() => {
                const { hiddenSteerIds, attachedSteersByMsgId } = buildSteerMessageGrouping(activeMessages);
                return activeMessages.map((msg, messageIndex) => {
                const timelineBefore =
                  messageIndex === executionTimelineInsertIndex ? executionTimelineNode : null;
                if (hiddenSteerIds.has(msg.id)) {
                  return timelineBefore ? <Fragment key={msg.id}>{timelineBefore}</Fragment> : null;
                }
                const attachedSteers = msg.role === "user" ? (attachedSteersByMsgId.get(msg.id) ?? []) : [];
                const displayContent =
                  msg.role === "user" && isSteerMessageContent(msg.content)
                    ? stripSteerPrefix(msg.content)
                    : msg.content;
                const copyContent =
                  attachedSteers.length > 0
                    ? [displayContent, ...attachedSteers.map((line) => `「${line}」`)].join("\n")
                    : displayContent;
                const persistedAnnotations = parsePersistedAnnotations(msg.context_json);
                // Render historical chat_ui tool calls as interactive cards
                if (chatUiToolCallIds.has(msg.id)) {
                  const cards = Object.values(historicalCards).filter((c) => c.afterMessageId === msg.id);
                  if (cards.length > 0) {
                    return (
                      <Fragment key={msg.id}>
                        {timelineBefore}
                        {cards.map((card) => (
                          <div key={card.requestId} className="message message-assistant">
                            <div className="message-role">{t("chat.piscis")}</div>
                            <div className="message-content">
                              {msg.content.trim() && <MessageContent content={msg.content} onOpenHarmonyCut={(projectId) => onNavigateTab?.("harmony-cut", { projectId, sessionId: displaySessionId })} onOpenArtifact={openArtifactInWorkbench} onOpenBrowser={openBrowserInWorkbench} />}
                              <InteractiveCard
                                requestId={card.requestId}
                                uiDefinition={card.uiDefinition}
                                submittedValues={card.submittedValues}
                                onSubmitted={
                                  displaySessionId
                                    ? () => markInteractiveSubmitted(displaySessionId, card.requestId)
                                    : undefined
                                }
                              />
                            </div>
                          </div>
                        ))}
                      </Fragment>
                    );
                  }
                }
                return (
                  <Fragment key={msg.id}>
                    {timelineBefore}
                    <div className={`message message-${msg.role}`} onContextMenu={(event) => showConversationMenu(event, copyContent)}>
                      <div className="message-role">
                        {msg.role === "user" ? t("chat.you") : t("chat.piscis")}
                      </div>
                      <div className="message-content">
                        <MessageContent content={displayContent} onOpenHarmonyCut={(projectId) => onNavigateTab?.("harmony-cut", { projectId, sessionId: displaySessionId })} onOpenArtifact={openArtifactInWorkbench} onOpenBrowser={openBrowserInWorkbench} />
                        {attachedSteers.length > 0 && (
                          <div className="user-steer-submessages">
                            {attachedSteers.map((steerLine, idx) => (
                              <div key={idx} className="user-steer-subline">
                                「{steerLine}」
                              </div>
                            ))}
                          </div>
                        )}
                        {msg.role === "user" && <MessageAttachments context={msg.context_json} onOpen={openArtifactInWorkbench} />}
                        {msg.role === "assistant" && !running && messageIndex === activeMessages.length - 1 && (
                          <ArtifactQuickLinks
                            artifacts={activeArtifacts}
                            onOpen={openArtifactInWorkbench}
                            onMenu={showFileMenu}
                          />
                        )}
                        {persistedAnnotations.length > 0 && (
                          <div className="message-annotation-badges" aria-label="成果批注">
                            {persistedAnnotations.map((annotation, index) => (
                              <span key={annotation.id} title={annotation.comment}>
                                <MessageSquareText size={12} />
                                {persistedAnnotationLabel(annotation, index)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                    {msg.role === "user" && mobileTaskCards
                      .filter(card => card.initiatingMessageId === msg.id)
                      .map(card => <MobileTaskCard key={card.taskId} card={card}
                        result={mobileTasks.find(task => task.id === card.taskId)?.result}
                        attachments={mobileAttachments.filter(item => item.taskId === card.taskId)}
                        onOpenAttachment={attachmentId => invoke("mobile_attachment_open", { attachmentId })} />)}
                  </Fragment>
                );
              });
              })()}

              {mobileTaskCards.filter(card => !card.initiatingMessageId ||
                !activeMessages.some(message => message.id === card.initiatingMessageId))
                .map(card => <MobileTaskCard key={card.taskId} card={card}
                  result={mobileTasks.find(task => task.id === card.taskId)?.result}
                  attachments={mobileAttachments.filter(item => item.taskId === card.taskId)}
                  onOpenAttachment={attachmentId => invoke("mobile_attachment_open", { attachmentId })} />)}

              {executionTimelineInsertIndex === activeMessages.length && executionTimelineNode}

              {/* Single streaming bubble — shows thinking dots until first text arrives,
                  then displays the latest streamed text. Disappears when running stops.
                  Hidden for IM sessions (headless agent, no real-time text stream). */}
              {running && !isImSession && (
                <div className="message message-assistant streaming-bubble">
                  <div className="message-role">{t("chat.piscis")}</div>
                  <div className="message-content">
                    {streamingCurrent ? (
                      <>
                        <MessageContent content={streamingCurrent} onOpenHarmonyCut={(projectId) => onNavigateTab?.("harmony-cut", { projectId, sessionId: displaySessionId })} onOpenArtifact={openArtifactInWorkbench} onOpenBrowser={openBrowserInWorkbench} />
                        <SiriFluidOrb size="sm" label="小亨正在生成..." />
                      </>
                    ) : (
                      <SiriFluidOrb size="md" label="小亨正在思考..." />
                    )}
                  </div>
                </div>
              )}

              {/* Interactive UI cards from chat_ui tool — rendered AFTER the streaming bubble
                  so they appear at the bottom of the conversation, always visible to the user.
                  The agent pauses streaming while waiting for user input, so the streaming
                  bubble is empty/hidden at this point anyway. */}
              {pendingLiveCards.map((card) => (
                <div key={card.requestId} className="message message-assistant">
                  <div className="message-role">{t("chat.piscis")}</div>
                  <div className="message-content">
                    <InteractiveCard
                      requestId={card.requestId}
                      uiDefinition={card.uiDefinition}
                      submittedValues={null}
                      listenOpen={card.listenOpen}
                      wizardStepHint={card.wizardStepHint}
                      onSubmitted={
                        displaySessionId
                          ? () => markInteractiveSubmitted(displaySessionId, card.requestId)
                          : undefined
                      }
                      onActionSent={
                        displaySessionId
                          ? () => {
                              setInteractiveCardsBySession((all) => {
                                const sessionCards = all[displaySessionId];
                                const c = sessionCards?.[card.requestId];
                                if (!c) return all;
                                return {
                                  ...all,
                                  [displaySessionId]: {
                                    ...sessionCards,
                                    [card.requestId]: { ...c, listenOpen: false },
                                  },
                                };
                              });
                            }
                          : undefined
                      }
                    />
                  </div>
                </div>
              ))}

              {userInputRequest && (
                <div className="message message-assistant">
                  <div className="message-role">{t("chat.piscis")}</div>
                  <div className="message-content">
                    <AskUserCard
                      request={userInputRequest}
                      onSubmit={async (requestId, answers, cancelled) => {
                        await chatApi.respondUserInput(requestId, answers, cancelled);
                        setUserInputRequest(null);
                      }}
                    />
                  </div>
                </div>
              )}

              {displaySessionId && (
                <HarvisChatJobs sessionId={displaySessionId} onOpen={openArtifactInWorkbench} onOpenUrl={openBrowserInWorkbench} />
              )}
              <div ref={messagesEndRef} />
            </div>

            {unreadCount > 0 && (
              <button
                className="chat-unread-badge"
                onClick={() => {
                  messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
                  setUnreadCount(0);
                }}
              >
                ↓ {t("chat.unreadMessages", { count: unreadCount })}
              </button>
            )}

            {isImSession && (
              <div style={{ padding: "8px 16px", fontSize: 12, color: "var(--text-muted)", borderTop: "1px solid var(--border)", textAlign: "center" }}>
                {t("chat.imSessionHint")}
              </div>
            )}

              </>
            ) : (
              <>
                {sendError && (
                  <div className="error-banner" role="alert">
                    <span>{sendError}</span>
                    <button className="error-dismiss" onClick={() => setSendError(null)}>✕</button>
                  </div>
                )}
              </>
            )}

            {!isImSession && <div
              ref={composerRef}
              className={`input-area${isDragging ? " drag-over" : ""}`}
              onDragEnter={handleComposerDragEnter}
              onDragOver={handleComposerDragOver}
              onDragLeave={handleComposerDragLeave}
              onDrop={(event) => { void handleComposerDrop(event); }}
            >
              {isDraft && (
                <h1 className="chat-draft-greeting">{displayName?.trim()
                  ? t("chat.draftTitleNamed", { name: displayName.trim() })
                  : t("chat.draftTitle")}</h1>
              )}
              <div className="spatial-composer-tray">
                <div className="spatial-composer-tray-left">
                  <span className="spatial-machine-badge">
                    <Monitor size={14} strokeWidth={1.8} aria-hidden="true" />
                    <span>此计算机</span>
                  </span>
                  <div className="composer-selector workspace-selector">
                    <ComposerDropdown
                      menuId="workspace"
                      icon={<FolderOpen size={13} strokeWidth={1.8} />}
                      triggerLabel={workspaceTriggerLabel}
                      triggerTitle={displayedWorkspace || t("chat.workspaceLabel")}
                      items={workspaceMenuItems}
                      open={composerMenuOpen === "workspace"}
                      onOpenChange={(open) => setComposerMenuOpen(open ? "workspace" : null)}
                      onSelect={(id) => { void handleWorkspaceMenuSelect(id); }}
                      disabled={running}
                      variant="wide"
                      placement="above"
                    />
                  </div>
                </div>
              </div>
              <div className="spatial-composer-card">
              {reviewChanges.length > 0 && (
                <div className="review-bar">
                  <div className="review-head">
                    <span className="review-title">
                      {t("chat.reviewChanges", { count: reviewChanges.length })}
                    </span>
                    <div className="review-actions">
                      <button
                        className="review-btn danger"
                        onClick={handleUndoReview}
                        disabled={undoingReview}
                      >
                        {undoingReview ? t("chat.reviewUndoing") : `↩ ${t("chat.reviewUndoAll")}`}
                      </button>
                      <button
                        className="review-btn"
                        onClick={handleKeepReview}
                        disabled={undoingReview}
                      >
                        ✓ {t("chat.reviewKeep")}
                      </button>
                    </div>
                  </div>
                  <ul className="review-files">
                    {reviewChanges.map((change) => (
                      <li key={change.id} className="review-file" title={change.rel_path}>
                        <span className={`review-tag ${change.existed ? "edit" : "new"}`}>
                          {change.existed ? t("chat.reviewEdit") : t("chat.reviewNew")}
                        </span>
                        <span className="review-path">{change.rel_path}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(selectedKoi || selectedSkills.length > 0 || pendingAttachments.length > 0 || activeAnnotationDraft.items.length > 0) && (
                <div className="pending-composer-strip">
                  {selectedKoi && (
                    <div className="pending-chip pending-chip-koi" title={t("chat.personaKoi")}>
                      <span className="pending-chip-icon">{selectedKoi.icon}</span>
                      <span className="pending-chip-name">{selectedKoi.name}</span>
                      <button type="button" className="pending-chip-remove" onClick={() => setSelectedKoi(null)} title={t("common.clear")}>✕</button>
                    </div>
                  )}
                  {selectedSkills.map((skill) => (
                    <div key={skill.id} className="pending-chip pending-chip-skill" title={t("chat.selectedSkill")}>
                      <span className="pending-chip-icon">{skill.icon || "⚡"}</span>
                      <span className="pending-chip-name">{skill.name}</span>
                      <button type="button" className="pending-chip-remove" onClick={() => removeSkill(skill.id)} title={t("common.clear")}>✕</button>
                    </div>
                  ))}
                  {pendingAttachments.map((item) => (
                    <div key={item.id} className="pending-chip pending-chip-attach">
                      {item.preview ? (
                        <img src={item.preview} className="pending-chip-thumb" alt={item.attachment.filename} />
                      ) : (
                        <span className="pending-chip-icon">📎</span>
                      )}
                      <span className="pending-chip-name" title={item.attachment.path}>
                        {item.attachment.filename ?? item.attachment.path}
                      </span>
                      <button type="button" className="pending-chip-remove" onClick={() => removeAttachment(item.id)} title={t("chat.removeAttachment")}>✕</button>
                    </div>
                  ))}
                  {activeAnnotationDraft.items.map((annotation, index) => (
                    <div key={annotation.id} className={`pending-chip pending-chip-annotation${annotation.status === "failed" ? " is-failed" : ""}`} title={annotation.comment}>
                      <button
                        type="button"
                        className="pending-annotation-anchor"
                        onClick={() => {
                          if (!displaySessionId) return;
                          setWorkbenchOpenBySession((current) => ({ ...current, [displaySessionId]: true }));
                          setFocusedAnnotationId(null);
                          requestAnimationFrame(() => setFocusedAnnotationId(annotation.id));
                        }}
                        aria-label={`${t("chat.annotationEdit")}：${annotationAnchor(annotation, index)}`}
                      >
                        <MessageSquareText size={13} />
                        <span>{annotationAnchor(annotation, index)}</span>
                      </button>
                      <button
                        type="button"
                        className="pending-chip-remove"
                        onClick={() => discardAnnotation(annotation.id)}
                        title={t("chat.annotationRemove")}
                        aria-label={`${t("chat.annotationRemove")}：${annotationAnchor(annotation, index)}`}
                      >✕</button>
                    </div>
                  ))}
                </div>
              )}
              <textarea
                ref={textareaRef}
                className="chat-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                onCompositionStart={() => { composingInput.current = true; }}
                onCompositionEnd={() => { composingInput.current = false; }}
                onBlur={() => { composingInput.current = false; }}
                onPaste={handlePaste}
                placeholder={running ? "执行中可直接输入补充或纠偏指令，按 Enter 插话引导…" : t("chat.inputPlaceholder")}
                rows={3}
                disabled={false}
              />
              <div className="input-actions">
                <div className="spatial-composer-left">
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={handleAttach}
                    disabled={running}
                    title={t("chat.attachFile")}
                    aria-label={t("chat.attachFile")}
                  >
                    <Plus size={18} strokeWidth={2} />
                  </button>
                  <div className="composer-selector skill-selector">
                    <ComposerDropdown
                      menuId="skill"
                      icon={<Sparkles size={14} strokeWidth={1.8} />}
                      triggerLabel={t("chat.skillSelectPlaceholder")}
                      items={skillMenuItems}
                      open={composerMenuOpen === "skill"}
                      onOpenChange={(open) => setComposerMenuOpen(open ? "skill" : null)}
                      onSelect={handleSkillMenuSelect}
                      disabled={running}
                      searchPlaceholder={t("chat.composerSearchSkill")}
                      emptyLabel={t("ide.noResults")}
                      closeOnSelect={false}
                      placement="above"
                    />
                  </div>
                  {displaySessionId && (
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={handleShowContextPreview}
                      disabled={contextPreviewLoading}
                      title={t("chat.debugContextTitle")}
                      aria-label={t("chat.debugContextTitle")}
                    >
                      {contextPreviewLoading ? "…" : <Search size={15} strokeWidth={1.8} />}
                    </button>
                  )}
                </div>
                <div className="spatial-composer-right">
                  <div className="composer-selector model-selector">
                    <ComposerDropdown
                      menuId="model"
                      headerTitle="Model"
                      icon={<BrainCircuit size={14} strokeWidth={1.8} />}
                      triggerLabel={selectedModelLabel}
                      items={modelMenuItems}
                      open={composerMenuOpen === "model"}
                      onOpenChange={(open) => setComposerMenuOpen(open ? "model" : null)}
                      onSelect={(id) => setSelectedModelOverride(id === defaultModelItemId ? "" : id)}
                      disabled={running}
                      searchPlaceholder={t("chat.modelSelectPlaceholder")}
                      emptyLabel={t("ide.noResults")}
                      placement="above"
                      footer={
                        <ModelUsageFooter
                          usage={displaySessionId ? contextUsage[displaySessionId] : undefined}
                          modelName={selectedModelLabel}
                          onOpenUsagePanel={workbenchScope ? () => {
                            setComposerMenuOpen(null);
                            setWorkbenchOpenBySession((current) => ({ ...current, [workbenchScope]: true }));
                          } : undefined}
                        />
                      }
                    />
                  </div>
                  {running ? (
                    <div className="chat-composer-running-actions">
                      {input.trim().length > 0 && (
                        <PortalButton
                          metal
                          className="btn btn-primary chat-send-button spatial-send-circle"
                          onClick={handleSend}
                          title="插话引导（不中断当前任务）"
                          aria-label="插话引导"
                        >
                          <ArrowUp size={17} strokeWidth={2.3} />
                        </PortalButton>
                      )}
                      <button
                        type="button"
                        className="btn btn-danger spatial-stop-circle"
                        onClick={handleCancel}
                        title={t("common.stop")}
                        aria-label={t("common.stop")}
                      >
                        <Square size={13} fill="currentColor" />
                      </button>
                    </div>
                  ) : (
                    <>
                      {sharedTurnLabel && <span role="status" style={{ fontSize: 12, color: "var(--text-muted)" }}>{sharedTurnLabel}</span>}
                      <PortalButton
                        buttonRef={sendButton}
                        metal
                        className="btn btn-primary chat-send-button spatial-send-circle"
                        onClick={handleSend}
                        disabled={!canSend || sharedTurnBusy}
                        title={t("common.send")}
                        aria-label={t("common.send")}
                      >
                        <ArrowUp size={17} strokeWidth={2.3} />
                      </PortalButton>
                    </>
                  )}
                </div>
              </div>
              </div>
              {isDraft && (
                <AtelierLaunchpad
                  disabled={running}
                  onSelectPrompt={(prompt) => {
                    setInput((current) => mergeStarterPrompt(current, prompt));
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                />
              )}
            </div>}
          </>
        ) : sessionFilter === "cli" ? (
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true" style={{ fontSize: 48 }}>
              🐟
            </div>
            <div className="empty-state-title">{t("chat.cliEmptyTitle")}</div>
            <div className="empty-state-desc">{t("chat.cliEmptyDesc")}</div>
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-state-title">{t("chat.noChats")}</div>
          </div>
        )}
      </div>

      {workbenchScope && (
        <>
          {workbenchOpen && (
            <div
              className="workbench-resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整工具面板宽度"
              tabIndex={0}
              aria-valuemin={WORKBENCH_MIN_WIDTH}
              aria-valuenow={workbenchWidth}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const max = Math.max(WORKBENCH_MIN_WIDTH, (chatLayoutRef.current?.clientWidth ?? 980) - CHAT_MAIN_MIN_WIDTH);
                setWorkbenchWidth(width => event.key === "Home" ? WORKBENCH_MIN_WIDTH : event.key === "End" ? max : Math.min(max, Math.max(WORKBENCH_MIN_WIDTH, width + (event.key === "ArrowLeft" ? 32 : -32))));
              }}
              onPointerDown={beginWorkbenchResize}
            />
          )}
          <WorkbenchPanel
            key={workbenchScope}
            open={visible && workbenchOpen}
            width={workbenchWidth}
            sessionId={workbenchScope}
            draft={!displaySessionId}
            focusedArtifactId={displaySessionId ? focusedArtifactIdBySession[displaySessionId] : null}
            artifacts={displaySessionId ? workbenchArtifacts : []}
            execution={executionModel}
            annotations={activeAnnotationDraft.items}
            focusedAnnotationId={focusedAnnotationId}
            focusedArtifactUri={focusedArtifactUri}
            browserTarget={browserTarget}
            running={running}
            onStageAnnotation={stageAnnotation}
            onArtifactMenu={showFileMenu}
            onClose={() => setWorkbenchOpenBySession((current) => ({
              ...current,
              [workbenchScope]: false,
            }))}
          />
        </>
      )}

      {renameTarget && (
        <div className="permission-overlay" onClick={() => !renaming && setRenameTarget(null)}>
          <form className="project-create-dialog" role="dialog" aria-modal="true" aria-labelledby="session-rename-title"
            onClick={event => event.stopPropagation()} onSubmit={event => void confirmRenameSession(event)}
            onKeyDown={event => { if (event.key === "Escape" && !renaming) setRenameTarget(null); }}>
            <div className="project-create-heading"><Pencil size={17} /><h3 id="session-rename-title">{t("chat.sessionRename")}</h3></div>
            <label htmlFor="session-rename-input">{t("chat.sessionTitle")}</label>
            <input id="session-rename-input" autoFocus value={renameTarget.title} maxLength={120} disabled={renaming}
              onFocus={event => event.currentTarget.select()}
              onChange={event => setRenameTarget({ ...renameTarget, title: event.target.value })} />
            {renameError && <p role="alert">{renameError}</p>}
            <div className="project-create-actions">
              <button type="button" className="btn btn-secondary" disabled={renaming} onClick={() => setRenameTarget(null)}>{t("common.cancel")}</button>
              <button type="submit" className="btn btn-primary" disabled={renaming || !renameTarget.title.trim()}>{t("common.save")}</button>
            </div>
          </form>
        </div>
      )}
      {projectDialogOpen && (
        <div className="permission-overlay" onClick={() => !projectCreating && setProjectDialogOpen(false)}>
          <form
            className="project-create-dialog"
            onSubmit={(event) => { event.preventDefault(); void createProject(); }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="project-create-heading">
              <FolderOpen size={18} strokeWidth={1.8} />
              <div>
                <h3>{t("chat.createProject")}</h3>
                <p>{t("chat.createProjectDesc")}</p>
              </div>
            </div>
            <label htmlFor="project-name">{t("chat.projectName")}</label>
            <input
              id="project-name"
              autoFocus
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              placeholder={t("chat.projectNamePlaceholder")}
              disabled={projectCreating}
            />
            <label className="project-create-location-label">{t("chat.projectLocation")}</label>
            <div className="project-create-location-row">
              <div className="project-create-path">
                {projectParentDirectory || t("chat.projectRootMissing")}
              </div>
              <button type="button" className="btn" disabled={projectCreating} onClick={() => void chooseProjectParentDirectory()}>
                {t("common.browse")}
              </button>
            </div>
            {projectCreateError && <div className="project-create-error" role="alert">{projectCreateError}</div>}
            <div className="project-create-path">
              {projectParentDirectory ? joinWorkspacePath(projectParentDirectory, projectName || t("chat.projectNamePlaceholder")) : t("chat.projectRootMissing")}
            </div>
            <div className="project-create-actions">
              <button type="button" className="btn project-add-existing" disabled={projectCreating} onClick={() => void addExistingProjectDirectory()}>
                {t("chat.addExistingProject")}
              </button>
              <button type="button" className="btn" disabled={projectCreating} onClick={() => setProjectDialogOpen(false)}>{t("common.cancel")}</button>
              <button type="submit" className="btn btn-primary" disabled={projectCreating || !projectName.trim()}>
                {projectCreating ? t("common.loading") : t("common.create")}
              </button>
            </div>
          </form>
        </div>
      )}

      {permissionRequest && !nativePermissionDialog && (
        <div className="permission-overlay">
          <div className="permission-dialog">
          <h3>{t("chat.permissionTitle")}</h3>
          <p>{permissionRequest.description}</p>
            <div className="tool-info">
              <strong>{permissionRequest.toolName}</strong>
              <pre>{JSON.stringify(permissionRequest.toolInput, null, 2)}</pre>
            </div>
            <div className="actions">
              <button
                className="btn-deny"
                onClick={() => handlePermissionResponse(false)}
              >
                {t("chat.permissionDeny")}
              </button>
              <button
                className="btn-allow"
                onClick={() => handlePermissionResponse(true)}
              >
                {t("chat.permissionAllow")}
              </button>
              {permissionRequest.allowForSession && (
                <button className="btn-allow" onClick={() => handlePermissionResponse(true, true)}>
                  {t("chat.permissionAllowSession")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {contextPreview && (
        <div className="permission-overlay" onClick={() => setContextPreview(null)}>
          <div
            className="permission-dialog"
            style={{ maxWidth: 860, width: "92vw", maxHeight: "88vh", display: "flex", flexDirection: "column", padding: 0, overflow: "hidden" }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>{t("chat.debugContextTitle")}</span>
                <span style={{ fontSize: 11, color: "var(--text-muted)", background: "var(--bg-secondary)", padding: "2px 7px", borderRadius: 8, border: "1px solid var(--border)" }}>
                  {contextPreview.model}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {t("chat.contextPreviewStats", {
                    count: contextPreview.messages.length,
                    total: contextPreview.total_tokens.toLocaleString(),
                    budget: contextPreview.total_input_budget.toLocaleString(),
                  })}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                  {t("chat.contextPreviewBody", {
                    tokens: contextPreview.messages_tokens.toLocaleString(),
                    tools: contextPreview.tool_count,
                  })}
                </span>
                {contextPreview.rolling_summary_version > 0 && (
                  <span style={{ fontSize: 11, color: "var(--text-muted)", background: "var(--bg-secondary)", padding: "2px 7px", borderRadius: 8, border: "1px solid var(--border)" }}>
                    {t("chat.contextSummaryBadge", { version: contextPreview.rolling_summary_version })}
                  </span>
                )}
                <span style={{ fontSize: 11, color: "var(--text-muted)", background: "var(--bg-secondary)", padding: "2px 7px", borderRadius: 8, border: "1px solid var(--border)" }}>
                  {t("chat.contextInputTokens", { value: formatTokenCount(contextPreview.total_input_tokens) })}
                </span>
                <span style={{ fontSize: 11, color: "var(--text-muted)", background: "var(--bg-secondary)", padding: "2px 7px", borderRadius: 8, border: "1px solid var(--border)" }}>
                  {t("chat.contextOutputTokens", { value: formatTokenCount(contextPreview.total_output_tokens) })}
                </span>
                {contextPreview.last_compacted_at && (
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    {t("chat.contextLastCompacted", { time: formatContextTime(contextPreview.last_compacted_at) ?? contextPreview.last_compacted_at })}
                  </span>
                )}
                <div style={{ width: 60, height: 4, borderRadius: 2, background: "var(--bg-secondary)", overflow: "hidden" }}>
                  <div style={{
                    height: "100%",
                    width: `${Math.min(100, Math.round(contextPreview.total_tokens / contextPreview.total_input_budget * 100))}%`,
                    background: contextPreview.total_tokens / contextPreview.total_input_budget > 0.85 ? "#e05c5c" : "var(--accent)",
                    borderRadius: 2,
                  }} />
                </div>
              </div>
              <button
                onClick={() => setContextPreview(null)}
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: 18, color: "var(--text-muted)", lineHeight: 1, padding: "0 4px" }}
              >✕</button>
            </div>

            {/* Message list — no tabs, just the raw LLM context */}
            <div style={{ flex: 1, overflowY: "auto", padding: "10px 14px" }}>
              {contextPreview.messages.length === 0 ? (
                <div style={{ color: "var(--text-muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>{t("chat.debugNoMessages")}</div>
              ) : (
                contextPreview.messages.map((msg, msgIdx) => (
                  <div key={msgIdx} style={{ marginBottom: 8, borderRadius: 6, border: "1px solid var(--border)", overflow: "hidden" }}>
                    {/* Role header */}
                    <div style={{
                      display: "flex", justifyContent: "space-between", alignItems: "center",
                      padding: "4px 10px",
                      background: msg.role === "user" ? "rgba(var(--accent-rgb),0.10)" : "var(--bg-secondary)",
                      fontSize: 11, fontWeight: 700, letterSpacing: "0.06em",
                    }}>
                      <span style={{ color: msg.role === "user" ? "var(--accent)" : "var(--text-secondary)", textTransform: "uppercase" }}>
                        {msg.role}
                      </span>
                      <span style={{ color: "var(--text-muted)", fontWeight: 400, fontSize: 11 }}>~{msg.tokens} tok</span>
                    </div>
                    {/* Blocks */}
                    <div style={{ background: "var(--bg-primary)" }}>
                      {msg.blocks.map((block, blockIdx) => {
                        const key = `${msgIdx}-${blockIdx}`;
                        const expanded = expandedBlocks.has(key);
                        const sep = blockIdx > 0 ? { borderTop: "1px solid var(--border)" } : {};
                        if (block.type === "text") {
                          return (
                            <pre key={blockIdx} style={{
                              margin: 0, padding: "8px 10px",
                              fontSize: 12, lineHeight: 1.55,
                              whiteSpace: "pre-wrap", wordBreak: "break-word",
                              color: "var(--text-primary)",
                              ...sep,
                            }}>
                              {block.text || <span style={{ color: "var(--text-muted)", fontStyle: "italic" }}>(empty)</span>}
                            </pre>
                          );
                        }
                        if (block.type === "tool_use") {
                          let inputParsed: Record<string, unknown> | null = null;
                          try { inputParsed = JSON.parse(block.input); } catch { /* raw */ }
                          return (
                            <div key={blockIdx} style={sep}>
                              <button onClick={() => toggleBlock(key)} style={{
                                display: "flex", alignItems: "center", gap: 6, width: "100%",
                                padding: "5px 10px", background: "rgba(120,180,255,0.06)",
                                border: "none", cursor: "pointer", textAlign: "left",
                              }}>
                                <span style={{ fontSize: 11, color: "#7ab4ff", fontFamily: "monospace", fontWeight: 700 }}>⚙ {block.name}</span>
                                <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "monospace" }}>{block.id}</span>
                                <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-muted)" }}>{expanded ? "▲" : "▼"}</span>
                              </button>
                              {expanded && (
                                <pre style={{
                                  margin: 0, padding: "6px 10px 8px",
                                  fontSize: 11, lineHeight: 1.5,
                                  whiteSpace: "pre-wrap", wordBreak: "break-word",
                                  color: "var(--text-primary)",
                                  background: "rgba(120,180,255,0.04)",
                                  borderTop: "1px solid var(--border)",
                                }}>
                                  {inputParsed !== null ? JSON.stringify(inputParsed, null, 2) : block.input}
                                </pre>
                              )}
                            </div>
                          );
                        }
                        if (block.type === "tool_result") {
                          const isErr = block.is_error;
                          return (
                            <div key={blockIdx} style={sep}>
                              <button onClick={() => toggleBlock(key)} style={{
                                display: "flex", alignItems: "center", gap: 6, width: "100%",
                                padding: "5px 10px",
                                background: isErr ? "rgba(224,92,92,0.06)" : "rgba(80,200,120,0.06)",
                                border: "none", cursor: "pointer", textAlign: "left",
                              }}>
                                <span style={{ fontSize: 11, fontFamily: "monospace", fontWeight: 700, color: isErr ? "#e05c5c" : "#50c878" }}>
                                  {isErr ? "✗" : "✓"} result
                                </span>
                                <span style={{ fontSize: 10, color: "var(--text-muted)", fontFamily: "monospace" }}>{block.tool_use_id}</span>
                                {block.truncated && <span style={{ fontSize: 10, color: "#e0a050" }}>truncated</span>}
                                <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-muted)" }}>{expanded ? "▲" : "▼"}</span>
                              </button>
                              {expanded && (
                                <pre style={{
                                  margin: 0, padding: "6px 10px 8px",
                                  fontSize: 11, lineHeight: 1.5,
                                  whiteSpace: "pre-wrap", wordBreak: "break-word",
                                  color: isErr ? "#e05c5c" : "var(--text-primary)",
                                  background: isErr ? "rgba(224,92,92,0.04)" : "rgba(80,200,120,0.04)",
                                  borderTop: "1px solid var(--border)",
                                  maxHeight: 400, overflowY: "auto",
                                }}>
                                  {block.content}
                                </pre>
                              )}
                            </div>
                          );
                        }
                        if (block.type === "image") {
                          return (
                            <div key={blockIdx} style={{ padding: "5px 10px", fontSize: 11, color: "var(--text-muted)", fontStyle: "italic", ...sep }}>
                              {block.note}
                            </div>
                          );
                        }
                        return null;
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={!!deleteTarget}
        title={t("chat.confirmDeleteTitle")}
        message={t("chat.confirmDeleteMessage", { name: deleteTarget?.title ?? "" })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        loading={deletingSession}
        onConfirm={confirmDeleteSession}
        onCancel={() => !deletingSession && setDeleteTarget(null)}
      />
      <ConfirmDialog
        open={!!projectRemoveTarget}
        title={t("chat.removeProjectTitle")}
        message={t("chat.removeProjectMessage", { name: projectRemoveTarget?.name ?? "" })}
        confirmLabel={t("chat.removeProject")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => {
          const path = projectRemoveTarget?.path;
          if (path) {
            setProjectDirectories((current) => current.filter(
              (directory) => normalizeWorkspacePath(directory) !== normalizeWorkspacePath(path),
            ));
            if (isDraft && normalizeWorkspacePath(draftWorkspace) === normalizeWorkspacePath(path)) beginDraft();
          }
          setProjectRemoveTarget(null);
        }}
        onCancel={() => setProjectRemoveTarget(null)}
      />

      {/* Plan resume dialog — shown when user sends a message while unfinished todos exist */}
      {planResumeDialog && !nativePlanResumeDialog && (
        <div
          style={{
            position: "fixed", inset: 0, zIndex: 9999,
            background: "rgba(0,0,0,0.45)",
            display: "flex", alignItems: "center", justifyContent: "center",
          }}
          onClick={() => setPlanResumeDialog(null)}
        >
          <div
            style={{
              background: "var(--bg-primary)", borderRadius: 12,
              padding: "24px 28px", maxWidth: 420, width: "90%",
              boxShadow: "0 8px 32px rgba(0,0,0,0.3)",
              border: "1px solid var(--border)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 10 }}>
              {t("chat.planResumeTitle")}
            </div>
            <div style={{ fontSize: 13, color: "var(--text-secondary)", marginBottom: 20, lineHeight: 1.5 }}>
              {t("chat.planResumeMessage", {
                count: activePlan.filter(i => i.status === "pending" || i.status === "in_progress").length
              })}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                onClick={async () => {
                  const { pendingContent, pendingAttachments, pendingSkills, pendingKoi } = planResumeDialog;
                  setPlanResumeDialog(null);
                  await doSend(pendingContent, pendingAttachments, pendingSkills, pendingKoi, false);
                }}
                style={{
                  padding: "8px 16px", fontSize: 13, fontWeight: 600,
                  background: "var(--accent)", color: "#fff",
                  border: "none", borderRadius: 6, cursor: "pointer", textAlign: "left",
                }}
              >
                {t("chat.planResumeContinue")}
              </button>
              <button
                onClick={async () => {
                  const { pendingContent, pendingAttachments, pendingSkills, pendingKoi } = planResumeDialog;
                  setPlanResumeDialog(null);
                  await doSend(pendingContent, pendingAttachments, pendingSkills, pendingKoi, true);
                }}
                style={{
                  padding: "8px 16px", fontSize: 13, fontWeight: 600,
                  background: "#dc3545", color: "#fff",
                  border: "none", borderRadius: 6, cursor: "pointer", textAlign: "left",
                }}
              >
                {t("chat.planResumeClear")}
              </button>
              <button
                onClick={() => setPlanResumeDialog(null)}
                style={{
                  padding: "8px 16px", fontSize: 13,
                  background: "var(--bg-secondary)", color: "var(--text-secondary)",
                  border: "1px solid var(--border)", borderRadius: 6, cursor: "pointer", textAlign: "left",
                }}
              >
                {t("chat.planResumeCancelSend")}
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </>
  );
}

import { linkifyPaths, stripSendMarkers, isLocalPath, localFileKey, localPathToUri, uriToNativePath } from "../../utils/linkify";

function harmonyCutProjectIdFromHref(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, window.location.origin);
    const isInternalPath = url.pathname === "/harmony-cut";
    const isLocalWorkbench =
      url.hostname === "127.0.0.1" &&
      url.port === "8765" &&
      url.searchParams.has("project");
    if (!isInternalPath && !isLocalWorkbench) return null;
    return url.searchParams.get("project_id") || url.searchParams.get("project");
  } catch {
    return null;
  }
}

function ArtifactQuickLinks({ artifacts, onOpen, onMenu }: {
  artifacts: SessionArtifact[];
  onOpen: (uri: string) => void;
  onMenu: OpenArtifactMenu;
}) {
  const { t } = useTranslation();
  const deliverables = artifacts.filter((artifact) => artifact.uri).slice(0, 6);
  if (deliverables.length === 0) return null;

  return (
    <section className="message-artifact-links" aria-label="本轮成果">
      <div className="message-artifact-links-label">
        <FileOutput size={14} strokeWidth={1.8} />
        <span>本轮成果</span>
      </div>
      {deliverables.map((artifact) => (
        <div key={artifact.id} className="message-artifact-link-row" data-conversation-file={artifact.uri}
          onContextMenu={event => { if (canUseFileMenu(artifact.uri)) onMenu(event, artifact.uri, "context"); }}>
          <button type="button" className="message-artifact-link" onClick={() => onOpen(artifact.uri!)} title={artifact.uri!}>
          <FileText size={15} strokeWidth={1.8} />
          <span className="message-artifact-link-copy">
            <strong>{artifact.name}</strong>
            <small>{artifact.uri}</small>
          </span>
          </button>
          {canUseFileMenu(artifact.uri) && <button type="button" aria-haspopup="menu" className="artifact-action-trigger"
            aria-label={`${t("chat.fileOpenWith")}: ${artifact.name}`} title={t("chat.fileOpenWith")}
            onClick={event => onMenu(event, artifact.uri!, "open")}><ChevronDown size={15} /></button>}
        </div>
      ))}
    </section>
  );
}

// Renders message content with full Markdown support (GFM: tables, strikethrough, task lists, etc.)
function MessageContent({ content, onOpenHarmonyCut, onOpenArtifact, onOpenBrowser }: {
  content: string;
  onOpenHarmonyCut?: (projectId: string | null) => void;
  onOpenArtifact?: (uri: string) => void;
  onOpenBrowser?: (url: string, title?: string) => void;
}) {
  const processed = linkifyPaths(stripSendMarkers(content));
  const fallback = (
    <pre className="code-block">
      <span className="code-lang">text</span>
      <code>{content}</code>
    </pre>
  );
  return (
    <div className="markdown-body">
      <RenderErrorBoundary fallback={fallback}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={safeMessageUrl}
          components={{
            // Local paths and web URLs open in the current session workbench.
            a: ({ href, children }) => {
              const harmonyCutProjectId = harmonyCutProjectIdFromHref(href);
              if (harmonyCutProjectId !== null) {
                return (
                  <a
                    href={href}
                    title={href}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenHarmonyCut?.(harmonyCutProjectId);
                    }}
                  >
                    {children}
                  </a>
                );
              }
              if (isLocalPath(href)) {
                const normalizedUri = localPathToUri(uriToNativePath(href!));
                return (
                  <a
                    href="#"
                    data-conversation-file={normalizedUri}
                    title={uriToNativePath(href!)}
                    style={{ cursor: "pointer" }}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenArtifact?.(normalizedUri);
                    }}
                  >
                    {children}
                  </a>
                );
              }
              if (!href || href.startsWith("data:")) return <span>{children}</span>;
              if (/^https?:\/\//i.test(href)) {
                return (
                  <a
                    href={href}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenBrowser?.(href, typeof children === "string" ? children : href);
                    }}
                  >
                    {children}
                  </a>
                );
              }
              if (href.startsWith("#")) {
                return <a href={href}>{children}</a>;
              }
              if (/^mailto:/i.test(href)) {
                return (
                  <a
                    href={href}
                    onClick={(e) => {
                      e.preventDefault();
                      void openPath(href);
                    }}
                  >
                    {children}
                  </a>
                );
              }
              // Never allow an unhandled href (e.g. relative or malformed path) to navigate the main WebView.
              return (
                <a
                  href="#"
                  title={href}
                  onClick={(e) => {
                    e.preventDefault();
                  }}
                >
                  {children}
                </a>
              );
            },
            // Code blocks with language label; mermaid gets special rendering
            code: ({ className, children, ...props }) => {
              const isBlock = !!className;
              const lang = className?.replace("language-", "") ?? "";
              if (isBlock) {
                if (lang === "mermaid") {
                  return <MermaidBlock code={String(children).trimEnd()} />;
                }
                return (
                  <pre className="code-block">
                    {lang && <span className="code-lang">{lang}</span>}
                    <code>{children}</code>
                  </pre>
                );
              }
              // Inline code: if it looks like a local file path, render as clickable link
              const text = String(children);
              if (isLocalPath(text)) {
                const uri = `file:///${text.replace(/\\/g, "/").replace(/^\//, "")}`;
                return (
                  <a
                    href="#"
                    data-conversation-file={uri}
                    title={text}
                    style={{ cursor: "pointer" }}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenArtifact?.(uri);
                    }}
                  >
                    {text}
                  </a>
                );
              }
              return <code className="inline-code" {...props}>{children}</code>;
            },
            // Tables: wrap in a scrollable container so wide tables don't stretch the bubble
            table: ({ children }) => (
              <div className="table-scroll-wrapper">
                <table>{children}</table>
              </div>
            ),
            // Inline images — clickable for full-size view
            img: ({ src, alt }) => {
              const resolvedSrc = messageImageSrc(src);
              if (!resolvedSrc) return <span>{alt || "图片不可用"}</span>;
              return (
                <img
                  src={resolvedSrc}
                  alt={alt || "image"}
                  className="message-image"
                  onClick={(event) => {
                    if (src && isLocalPath(src)) onOpenArtifact?.(localPathToUri(uriToNativePath(src)));
                    else if (src && /^https?:\/\//i.test(src)) onOpenBrowser?.(src, alt);
                    event.stopPropagation();
                  }}
                />
              );
            },
          }}
        >
          {processed}
        </ReactMarkdown>
      </RenderErrorBoundary>
    </div>
  );
}
