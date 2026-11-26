/**
 * Tauri IPC — chat domain.
 *
 * Sessions, chat turn execution & streaming events, scheduler, IM gateway
 * channels (+ WeChat login handshake), Fish subagent listing, and the LLM
 * collaboration-trial harness.
 *
 * Mirrors Rust-side `src-tauri/src/commands/chat.rs` + `commands/chat/*`.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import type { WorkbenchCommentContext } from "../../components/Chat/annotation/types";

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface Session {
  source: string;         // "chat" | "im_telegram" | "im_feishu" | ...
  id: string;
  title?: string;
  status: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  rolling_summary?: string;
  rolling_summary_version?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
  last_compacted_at?: string | null;
  /** Per-session workspace override. When set, replaces global workspace_root for this session. */
  workspace_root?: string | null;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  created_at: string;
  /** JSON array of ToolUse ContentBlocks (assistant messages with tool calls) */
  tool_calls_json?: string | null;
  /** JSON array of ToolResult ContentBlocks (user messages carrying tool results) */
  tool_results_json?: string | null;
  /** 1-based conversation turn index */
  turn_index?: number | null;
  /** Structured context for follow-up annotations; never rendered as message text. */
  context_json?: string | null;
}

export interface TurnExecutionEventRecord {
  id: string;
  session_id: string;
  turn_id: string;
  sequence: number;
  event_type: string;
  payload: unknown;
  created_at: string;
}

export interface SessionArtifact {
  id: string;
  session_id: string;
  name: string;
  artifact_type: string;
  uri?: string | null;
  content_summary: string;
  source_tool?: string | null;
  tool_use_id?: string | null;
  metadata_json?: string | null;
  created_at: string;
}

export interface ArtifactPreviewPayload {
  kind: "image" | "text" | "code" | "html" | "pdf" | "external";
  uri: string;
  content?: string | null;
  media_type?: string | null;
  truncated: boolean;
  size_bytes: number;
  preview_url?: string | null;
  preview_base_url?: string | null;
  is_outside_workspace?: boolean;
}

export const sessionsApi = {
  create: (title?: string, source?: string) =>
    invoke<Session>("create_session", { title, source }),
  list: (limit = 20, offset = 0) =>
    invoke<{ sessions: Session[]; total: number }>("list_sessions", { limit, offset }),
  delete: (sessionId: string) => invoke<void>("delete_session", { sessionId }),
  rename: (sessionId: string, title: string) => invoke<void>("rename_session", { sessionId, title }),
  getMessages: (sessionId: string, limit = 100, offset = 0) =>
    invoke<ChatMessage[]>("get_messages", { sessionId, limit, offset }),
  /** Set or clear per-session workspace override. Pass null to revert to global. */
  setWorkspace: (sessionId: string, workspaceRoot: string | null) =>
    invoke<void>("set_session_workspace", { sessionId, workspaceRoot }),
};

export const artifactsApi = {
  list: (sessionId: string, limit = 100) =>
    invoke<SessionArtifact[]>("list_session_artifacts", { sessionId, limit }),
  onUpdated: (sessionId: string, handler: (artifact: SessionArtifact) => void): Promise<UnlistenFn> =>
    listen<SessionArtifact>(`session_artifacts_updated_${sessionId}`, (event) => handler(event.payload)),
};

// ---------------------------------------------------------------------------
// Chat turns (chat_send, chat_cancel, agent_event_* stream)
// ---------------------------------------------------------------------------

export interface ChatAttachment {
  /** MIME type, e.g. "image/png", "application/pdf" */
  media_type: string;
  /** Local absolute file path (for non-image files or non-vision models) */
  path?: string;
  /** Base64-encoded file data (for images with vision models) */
  data?: string;
  /** Original filename */
  filename?: string;
}

export type AgentEventType =
  | { type: "run_status"; iteration: number; phase: "thinking" | "executing_tools" | "retrying" | "closing"; detail: string }
  | { type: "text_segment_start"; iteration: number }
  | { type: "text_delta"; delta: string }
  | { type: "reasoning_summary_start"; id: string; summary_index: number }
  | { type: "reasoning_summary_delta"; id: string; summary_index: number; delta: string }
  | { type: "tool_start"; id: string; name: string; input: unknown }
  | { type: "tool_output_delta"; id: string; delta: string }
  | { type: "tool_end"; id: string; name: string; result: string; is_error: boolean }
  | { type: "message_commit"; message: unknown }
  | { type: "permission_request"; request_id: string; tool_name: string; tool_input: unknown; description: string; allow_for_session?: boolean }
  | { type: "permission_resolved"; request_id: string }
  | { type: "interactive_ui"; request_id: string; ui_definition: unknown }
  | { type: "interactive_ui_patch"; request_id: string; patch: unknown }
  | { type: "interactive_ui_listen"; request_id: string }
  | {
      type: "context_usage";
      estimated_input_tokens: number;
      total_input_budget: number;
      /** 60% of total_input_budget — proactive compaction fires above this line. */
      trigger_threshold: number;
      cumulative_input_tokens: number;
      cumulative_output_tokens: number;
      rolling_summary_version: number;
      /** Configured auto-compact threshold step (0 = cumulative trigger disabled). */
      auto_compact_threshold: number;
      /** p8 — optional per-layer token attribution (persona/scene/memory/project/
       *  platform_hint/tool_defs/history_text/history_tool_result_full/
       *  history_tool_result_receipt/rolling_summary/state_frame/vision/
       *  request_overhead). Absent when the emitter hasn't computed it. */
      layered_breakdown?: {
        persona: number;
        scene: number;
        memory: number;
        project: number;
        platform_hint: number;
        tool_defs: number;
        history_text: number;
        history_tool_result_full: number;
        history_tool_result_receipt: number;
        rolling_summary: number;
        state_frame: number;
        vision: number;
        request_overhead: number;
      };
    }
  | { type: "done"; total_input_tokens: number; total_output_tokens: number }
  | { type: "turn_steered"; content: string }
  | {
      type: "user_input_request";
      request_id: string;
      questions: Array<{
        id: string;
        header?: string;
        question: string;
        multiSelect?: boolean;
        isOther?: boolean;
        isSecret?: boolean;
        options?: Array<{ label: string; description?: string }> | null;
      }>;
    }
  | { type: "user_input_resolved"; request_id: string }
  | { type: "cancelled" }
  | { type: "error"; message: string }
  | {
      type: "plan_update";
      items: Array<{
        id: string;
        content: string;
        status: "pending" | "in_progress" | "completed" | "cancelled";
      }>;
    }
  | {
      type: "fish_progress";
      fish_id: string;
      fish_name: string;
      /** 1-based iteration index inside the Fish agent loop */
      iteration: number;
      /** Which tool the Fish is currently calling (null = LLM thinking) */
      tool_name: string | null;
      /** "thinking" | "thinking_text" | "tool_call" | "tool_done" | "done" */
      status: string;
      /** For status="thinking_text": streaming text delta from the Fish LLM */
      text_delta?: string;
    };

export interface ChatSendOptions {
  attachments?: ChatAttachment[];
  /** @deprecated use attachments */
  attachment?: ChatAttachment;
  explicitSkills?: string[];
  personaKoiId?: string;
  modelOverride?: string;
  userContext?: string;
  clearPlan?: boolean;
  commentContexts?: WorkbenchCommentContext[];
}

export interface CodexRuntimeDiagnostic {
  running: boolean;
  displayVersion: string;
  packageVersion: string;
  targetCodexVersion: string;
  executable?: string | null;
  userAgent?: string | null;
  codexHome: string;
  versionMatchesTarget?: boolean | null;
  mappedSessions: number;
  stderrTail: string[];
}

export interface CodexTurnStarted {
  threadId: string;
  turnId: string;
}

export interface CodexChatAttachment {
  path: string;
  name: string;
  mediaType: string;
}

export const chatApi = {
  send: (sessionId: string, content: string, options?: ChatSendOptions) => {
    const attachments =
      options?.attachments ??
      (options?.attachment ? [options.attachment] : undefined);
    return invoke<void>("codex_chat_send", {
      sessionId,
      content,
      attachment: options?.attachment ?? null,
      attachments: attachments ?? null,
      explicitSkills: options?.explicitSkills ?? null,
      personaKoiId: options?.personaKoiId ?? null,
      modelOverride: options?.modelOverride ?? null,
      userContext: options?.userContext ?? null,
      commentContexts: options?.commentContexts ?? null,
      clearPlan: options?.clearPlan ?? true,
    });
  },
  steer: (sessionId: string, content: string) =>
    invoke<boolean>("codex_chat_steer", { sessionId, content }),
  respondUserInput: (
    requestId: string,
    answers: Record<string, { answers: string[] }>,
    cancelled = false,
  ) =>
    invoke<void>("codex_respond_user_input", { requestId, answers, cancelled }),
  cancel: (sessionId: string) =>
    invoke<void>("codex_chat_cancel", { sessionId }),
  getExecutionHistory: (sessionId: string, limit = 500) =>
    invoke<TurnExecutionEventRecord[]>("get_turn_execution_history", { sessionId, limit }),
  getArtifactPreview: (sessionId: string, uri: string, allowNetwork = false, allowDirectory = false) =>
    invoke<ArtifactPreviewPayload>("get_artifact_preview", { sessionId, uri, ...(allowNetwork ? { allowNetwork: true } : {}), ...(allowDirectory ? { allowDirectory: true } : {}) }),
  saveArtifactCopy: (sessionId: string, uri: string, destination: string) =>
    invoke<number>("save_artifact_copy", { sessionId, uri, destination }),
  artifactFileAction: (sessionId: string, uri: string, action: "open" | "open_with" | "reveal" | "copy_file") =>
    invoke<void>("artifact_file_action", { sessionId, uri, action }),
  onEvent: (sessionId: string, handler: (event: AgentEventType) => void): Promise<UnlistenFn> =>
    listen<AgentEventType>(`agent_event_${sessionId}`, (e) => handler(e.payload)),
};

/** b1 Codex harness channel. Kept separate until all legacy business tools are exposed by MCP. */
export const codexChatApi = {
  diagnostic: (start = false) =>
    invoke<CodexRuntimeDiagnostic>("codex_runtime_diagnostic", { start }),
  send: (params: {
    sessionId: string;
    content: string;
    workspaceRoot: string;
    provider: string;
    model: string;
    permissionMode?: "restricted" | "approval" | "full";
    attachments?: CodexChatAttachment[];
  }) => invoke<CodexTurnStarted>("codex_chat_send", params),
  cancel: (threadId: string, turnId: string) =>
    invoke<void>("codex_chat_cancel", { threadId, turnId }),
};

// ---------------------------------------------------------------------------
// File journal — per-turn pre-edit snapshots powering "Undo All".
// Backed by the WorkBuddy file journal.
// ---------------------------------------------------------------------------

export interface JournalChange {
  id: number;
  /** Workspace-relative path, forward slashes. */
  rel_path: string;
  /** "file_write" | "file_edit". */
  tool_name: string;
  /** Whether the file existed before the edit (false => agent created it). */
  existed: boolean;
  /** Whether the edit actually applied. */
  applied: boolean;
}

export const journalApi = {
  /** Files changed by the latest turn (applied, not yet undone), newest first. */
  listChanges: (sessionId: string) =>
    invoke<JournalChange[]>("journal_list_changes", { sessionId }),
  /** Undo every change from the latest turn; returns restored relative paths. */
  undoLast: (sessionId: string) =>
    invoke<string[]>("journal_undo_last", { sessionId }),
};

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

export interface ScheduledTask {
  id: string;
  name: string;
  description?: string;
  cron_expression: string;
  task_prompt: string;
  notify_targets_json?: string;
  status: string;
  last_run_status?: string;
  run_count: number;
  last_run_at?: string;
  next_run_at?: string;
  created_at: string;
}

export const schedulerApi = {
  list: () => invoke<{ tasks: ScheduledTask[]; total: number }>("list_tasks"),
  create: (params: {
    name: string;
    description?: string;
    cron_expression: string;
    task_prompt: string;
    notify_targets?: string[];
  }) => invoke<ScheduledTask>("create_task", params),
  update: (params: {
    task_id: string;
    name?: string;
    cron_expression?: string;
    task_prompt?: string;
    notify_targets?: string[];
    status?: string;
  }) => invoke<void>("update_task", params),
  delete: (taskId: string) => invoke<void>("delete_task", { taskId }),
  runNow: (taskId: string) => invoke<string>("run_task_now", { taskId }),
};

// ---------------------------------------------------------------------------
// Gateway / IM channels
// ---------------------------------------------------------------------------

export type ChannelStatus =
  | "Disconnected"
  | "Connecting"
  | "Connected"
  | { Error: string };

export interface ChannelInfo {
  name: string;
  status: ChannelStatus;
  connected_at?: number;
}

export const gatewayApi = {
  list: () => invoke<{ channels: ChannelInfo[] }>('list_gateway_channels'),
  connect: () => invoke<{ channels: ChannelInfo[] }>('connect_gateway_channels'),
  disconnect: () => invoke<void>('disconnect_gateway_channels'),
};

// ---------------------------------------------------------------------------
// WeChat login handshake
// ---------------------------------------------------------------------------

export interface WechatLoginStatus {
  qr_data_url: string | null;
  qrcode_token: string | null;
  message: string;   // "scan_qr" | "wait" | "scaned" | "confirmed" | "connected" | "expired"
  connected: boolean;
  bot_id: string | null;
}

export const wechatApi = {
  startLogin: () => invoke<WechatLoginStatus>("start_wechat_login"),
  pollLogin: (qrcodeToken: string) =>
    invoke<WechatLoginStatus>("poll_wechat_login", { qrcodeToken }),
};

// ---------------------------------------------------------------------------
// Fish (小鱼) sub-Agents — read-only listing
// ---------------------------------------------------------------------------

export interface FishSettingOption {
  value: string;
  label: string;
}

export interface FishSettingDef {
  key: string;
  label: string;
  setting_type: string;
  default: string;
  placeholder: string;
  options: FishSettingOption[];
}

export interface FishAgentConfig {
  system_prompt: string;
  max_iterations: number;
  model: string;
}

/** Where a Fish definition comes from */
export type FishSource = "builtin" | "skill" | "user";

export interface FishDefinition {
  id: string;
  name: string;
  description: string;
  icon: string;
  tools: string[];
  agent: FishAgentConfig;
  settings: FishSettingDef[];
  builtin: boolean;
  /** "builtin" | "skill" | "user" */
  source: FishSource;
}

export const fishApi = {
  list: () => invoke<FishDefinition[]>('list_fish'),
};

// ---------------------------------------------------------------------------
// Collaboration Trial (LLM-driven debug harness)
// ---------------------------------------------------------------------------

export interface CollabTrialStep {
  name: string;
  koi_name: string;
  task: string;
  success: boolean;
  reply_preview: string;
  duration_ms: number;
}

export interface CollabTrialStatus {
  phase: string;
  pool_id: string;
  koi_ids: string[];
  steps: CollabTrialStep[];
  completed: boolean;
  error: string | null;
}

export const testApi = {
  runCollaborationTrial: () => invoke<CollabTrialStatus>("run_collaboration_trial"),
};
