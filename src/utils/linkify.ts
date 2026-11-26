/**
 * Shared utilities for linkifying local file paths in chat message content.
 * Used by both the main Chat view and the Pool Chat view.
 */

// Matches a Windows or Unix local path (bare, not inside a markdown link)
const LOCAL_PATH_RE =
  /(?<!\]\()(?<![`\w/\\])(((?:[A-Za-z]:[\\/]|\\\\)[^\s`"'<>[\]()（）【】*]+)|(?:\/(?:home|Users|tmp|var|etc|opt|srv|mnt|data)\/[^\s`"'<>[\]()（）【】*]+))/g;

// Matches a path wrapped in backticks: `C:\...` or `/home/user/...`
const BACKTICK_PATH_RE =
  /`(((?:[A-Za-z]:[\\/]|\\\\)[^\s`"'<>[\]()（）【】*]+)|(?:\/(?:home|Users|tmp|var|etc|opt|srv|mnt|data)\/[^\s`"'<>[\]()（）【】*]+))`/g;

// Splits text on existing markdown links so we can skip already-linked segments
const EXISTING_LINK_RE = /(\[[^\]]*\]\([^)]*\))/g;

const LEADING_SLASH_WINDOWS_PATH = /^\/([A-Za-z]:[\\/])/;
const UNIX_ABSOLUTE_PATH = /^\/(?:home|Users|tmp|var|etc|opt|srv|mnt|data|Volumes)\//;

export function normalizeLeadingSlashWindowsPath(p: string): string {
  return LEADING_SLASH_WINDOWS_PATH.test(p) ? p.slice(1) : p;
}

export function localPathToUri(p: string): string {
  const normalized = normalizeLeadingSlashWindowsPath(p.trim());
  const forward = normalized.replace(/\\/g, "/");
  const encoded = encodeURI(forward).replace(/[?#]/g, character => encodeURIComponent(character));
  return forward.startsWith("//")
    ? `file:${encoded}`
    : `file:///${encoded.replace(/^\//, "")}`;
}

/**
 * Convert local file paths in text to Markdown link syntax [path](file:///...).
 * Handles both bare paths and backtick-wrapped paths.
 * Does not double-wrap paths that are already inside a Markdown link.
 */
export function linkifyPaths(text: string): string {
  // Pass 1: replace backtick-wrapped paths in non-linked segments
  const pass1 = text
    .split(EXISTING_LINK_RE)
    .map((part, i) => {
      if (i % 2 === 1) return part; // already a markdown link — leave alone
      return part.replace(
        BACKTICK_PATH_RE,
        (_m, p) => `[${p}](${localPathToUri(p)})`,
      );
    })
    .join("");

  // Pass 2: replace bare paths, skipping already-linked segments (including those from pass1)
  return pass1
    .split(EXISTING_LINK_RE)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part.replace(
        LOCAL_PATH_RE,
        (match) => `[${match}](${localPathToUri(match)})`,
      );
    })
    .join("");
}

/**
 * Strip SEND_FILE: / SEND_IMAGE: marker lines from display text.
 * These markers are consumed by the backend for file dispatch.
 */
export function stripSendMarkers(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*SEND_(FILE|IMAGE):/i.test(line))
    .join("\n")
    .trim();
}

/**
 * Returns true if the href points to a local file path.
 * Also recognizes leading-slash Windows paths like `/C:/Users/...` emitted by
 * Markdown generators, as well as standard Unix absolute paths.
 */
export function isLocalPath(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim();
  return (
    trimmed.startsWith("file://") ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    LEADING_SLASH_WINDOWS_PATH.test(trimmed) ||
    trimmed.startsWith("\\\\") ||
    UNIX_ABSOLUTE_PATH.test(trimmed)
  );
}

/**
 * Convert a file:// URI (or leading-slash Windows path like /C:/Users/...)
 * back to a native OS path for shell.open() and artifact lookup.
 */
export function uriToNativePath(uri: string): string {
  const trimmed = uri.trim();
  if (/^file:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const path = decodeURIComponent(url.pathname);
      if (url.hostname) return `\\\\${url.hostname}${path.replace(/\//g, "\\")}`;
      return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, "\\") : path;
    } catch {
      return trimmed;
    }
  }
  if (LEADING_SLASH_WINDOWS_PATH.test(trimmed)) {
    let decoded = trimmed.slice(1);
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Raw filenames can contain literal %.
    }
    return decoded.replace(/\//g, "\\");
  }
  return trimmed;
}

export function localFileKey(reference: string): string {
  const path = uriToNativePath(reference.trim());
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path) ? path.replace(/\//g, "\\").toLowerCase() : path;
}
