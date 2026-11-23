use tauri::{AppHandle, Manager};

#[cfg(windows)]
pub(crate) fn get(app: &AppHandle) -> Option<tauri::Window> {
    // The Windows workbench attaches additional webviews to this window.
    app.get_window("main")
}

#[cfg(not(windows))]
pub(crate) fn get(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}
