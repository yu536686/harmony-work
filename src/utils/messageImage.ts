import { convertFileSrc } from "@tauri-apps/api/core";
import { localPathToUri } from "./linkify";

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const LEADING_SLASH_WINDOWS_PATH = /^\/[A-Za-z]:[\\/]/;
const ENCODED_WINDOWS_PATH = /^(?:\/?[A-Za-z]:%(?:5c|2f)|%5c%5c)/i;
const UNIX_FILE_PATH = /^\/(?:Users|home|tmp|var|mnt|Volumes|opt)\//;

function localImagePath(source: string): string | null {
  if (WINDOWS_PATH.test(source)) return source.replace(/\//g, "\\");
  if (LEADING_SLASH_WINDOWS_PATH.test(source)) {
    let stripped = source.slice(1);
    try { stripped = decodeURIComponent(stripped); } catch { /* literal % in filename */ }
    return stripped.replace(/\//g, "\\");
  }
  if (UNIX_FILE_PATH.test(source)) return source;
  if (!/^file:\/\//i.test(source)) return null;
  try {
    const url = new URL(source);
    if (url.protocol !== "file:") return null;
    const path = decodeURIComponent(url.pathname);
    if (url.hostname) return `\\\\${url.hostname}${path.replace(/\//g, "\\")}`;
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, "\\") : path;
  } catch {
    return null;
  }
}

export function safeMessageUrl(url: string, key?: string): string {
  if (key !== "src" && (WINDOWS_PATH.test(url) || LEADING_SLASH_WINDOWS_PATH.test(url) || ENCODED_WINDOWS_PATH.test(url))) {
    let path = url;
    try { path = decodeURIComponent(url); } catch { /* A raw Windows filename can contain %. */ }
    if (LEADING_SLASH_WINDOWS_PATH.test(path)) path = path.slice(1);
    if (WINDOWS_PATH.test(path) && !/[\u0000-\u001f]/.test(path)) return localPathToUri(path);
    return "";
  }
  if (/^(?:https?:\/\/|mailto:|#|\/)/i.test(url) || !url.includes(":")) return url;
  if (WINDOWS_PATH.test(url) || LEADING_SLASH_WINDOWS_PATH.test(url) || /^file:\/\//i.test(url) || SAFE_DATA_IMAGE.test(url)) return url;
  return "";
}

export function messageImageSrc(source: string | undefined): string {
  if (!source) return "";
  const path = localImagePath(source);
  if (path) return convertFileSrc(path);
  if (/^https?:\/\//i.test(source) || SAFE_DATA_IMAGE.test(source)) return source;
  return "";
}
