/** Pond / IDE assistant CLI sessions (`source === "cli"` or legacy title prefix). */
export function isPondCliSession(
  session: { source?: string | null; title?: string | null } | undefined | null,
): boolean {
  if (!session) return false;
  if (session.source === "cli") return true;
  const title = session.title ?? "";
  return title.startsWith("Piscis CLI") || title === "Piscis CLI";
}

export type MainChatSessionKind = "chat" | "im" | "cli";

/** Classify a session for the main Chat sidebar tabs (mirrors Chat/index.tsx). */
export function classifyMainChatSession(
  session: { source?: string | null; id?: string | null; title?: string | null } | undefined | null,
): MainChatSessionKind {
  if (isInternalSession(session)) return "chat";
  if (isPondCliSession(session)) return "cli";
  if (!session?.source || session.source === "chat" || session.source === "mobile") return "chat";
  return "im";
}

/** User-visible in the main Chat sidebar for the given filter tab. */
/** Scheduled task execution sessions (shown in Task Center, hidden from sidebar IM rail). */
export function isScheduledTaskSession(
  session: { source?: string | null; id?: string | null } | undefined | null,
): boolean {
  if (!session) return false;
  return session.source === "scheduled_task" || (session.id ?? "").startsWith("sched_");
}

export function isMainChatVisibleSession(
  session: { source?: string | null; id?: string | null; title?: string | null } | undefined | null,
  filter: MainChatSessionKind = "chat",
): boolean {
  if (!session || isInternalSession(session) || isScheduledTaskSession(session)) return false;
  return classifyMainChatSession(session) === filter;
}

/** First non-internal session suitable as the main Chat active session. */
export function pickMainChatActiveSession(
  sessions: Array<{ source?: string | null; id?: string | null; title?: string | null }>,
  filter: MainChatSessionKind = "chat",
): string | null {
  return sessions.find((s) => isMainChatVisibleSession(s, filter))?.id ?? null;
}

/** Returns true for internal/system sessions that should not appear in the main chat list. */
export function isInternalSession(session: { source?: string | null; id?: string | null } | undefined | null): boolean {
  if (!session) return false;
  const id = session.id ?? "";
  return session.source === "heartbeat"
    || session.source === "heartbeat_pool"
    || session.source === "codex_heartbeat_global"
    || session.source === "codex_heartbeat_pool"
    || session.source === "codex_staffdeck"

    || session.source === "piscis_inbox_global"
    || session.source === "piscis_inbox_pool"
    || session.source === "piscis_internal"
    || session.source === "piscis_pool"
    || session.source === "piscis_heartbeat_global"
    || session.source === "piscis_heartbeat_pool"
    || session.id === "heartbeat"
    || session.id === "workbuddy_heartbeat_global"
    || session.id === "piscis_inbox_global"
    || id.startsWith("xiaoheng_pool_")
    || id.startsWith("piscis_pool_")
    || id.startsWith("koi_runtime_")
    || id.startsWith("koi_notify_")
    || id.startsWith("koi_");
}
