import { AppWindow, ClipboardCopy, ExternalLink, Files, FolderOpen, Save } from "lucide-react";
import { save } from "@tauri-apps/plugin-dialog";
import { chatApi } from "../../services/tauri";
import { isLocalPath, uriToNativePath } from "../../utils/linkify";
import type { ConversationMenuAction } from "./ConversationContextMenu";
import { supportsNativeWorkbenchBrowser } from "./workbenchBrowserBridge";

export type ArtifactMenuMode = "context" | "open" | "share";
export type OpenArtifactMenu = (event: React.MouseEvent<HTMLElement>, uri: string, mode: ArtifactMenuMode) => void;

export function canUseFileMenu(uri: string | null | undefined): uri is string {
  return Boolean(uri && (isLocalPath(uri) || /^\/(?!\/)/.test(uri)));
}

export function artifactFileActions(sessionId: string, uri: string, mode: ArtifactMenuMode,
  onPreview: () => void, onError: (error: unknown) => void, t: (key: string) => string,
): ConversationMenuAction[] {
  const run = (op: () => Promise<unknown>) => () => { void op().catch(onError); };
  const native = (action: Parameters<typeof chatApi.artifactFileAction>[2]) =>
    run(() => chatApi.artifactFileAction(sessionId, uri, action));
  const path = uriToNativePath(uri);
  const copyPath: ConversationMenuAction = {
    label: t("chat.fileCopyPath"), icon: ClipboardCopy, run: run(() => navigator.clipboard.writeText(path)),
  };
  const systemOpen: ConversationMenuAction = { label: t("chat.fileDefaultApp"), icon: ExternalLink, run: native("open") };
  const choices: ConversationMenuAction[] = [
    { label: t("chat.filePreview"), icon: AppWindow, run: onPreview },
    systemOpen,
    ...(supportsNativeWorkbenchBrowser() ? [{ label: t("chat.fileChooseApp"), icon: AppWindow, run: native("open_with") }] : []),
  ];
  const reveal: ConversationMenuAction = { label: t("chat.fileLocation"), icon: FolderOpen, run: native("reveal") };

  if (mode === "share") return [
    ...(supportsNativeWorkbenchBrowser() ? [{ label: t("chat.fileCopy"), icon: Files, run: native("copy_file") }] : []),
    { label: t("chat.workbenchSaveAs"), icon: Save, run: run(async () => {
      const destination = await save({ defaultPath: path.split(/[\\/]/).pop() });
      if (destination) await chatApi.saveArtifactCopy(sessionId, uri, destination);
    }) },
    copyPath,
  ];
  if (mode === "open") return [...choices, reveal, copyPath];
  return [
    { ...systemOpen, label: t("chat.fileOpen") },
    { label: t("chat.fileOpenWith"), icon: AppWindow, items: choices },
    reveal,
    copyPath,
  ];
}
