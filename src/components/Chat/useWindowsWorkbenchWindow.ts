import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { supportsNativeWorkbenchBrowser } from "./workbenchBrowserBridge";

let windowRequest: Promise<unknown> = Promise.resolve();

function requestWindow(open: boolean, panelWidth: number) {
  windowRequest = windowRequest
    .then(() => invoke("set_windows_workbench_open", { open, panelWidth }))
    .catch(() => { /* The bounded split layout still works if the native resize is unavailable. */ });
}

export function useWindowsWorkbenchWindow(open: boolean, panelWidth: number) {
  const widthRef = useRef(panelWidth);
  widthRef.current = panelWidth;
  useEffect(() => {
    if (!open || !supportsNativeWorkbenchBrowser() || !isTauri()) return;
    requestWindow(true, Math.round(widthRef.current));
    return () => requestWindow(false, 0);
  }, [open]);
}
