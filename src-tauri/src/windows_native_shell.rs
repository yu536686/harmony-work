//! Native Windows 11 DWM Mica backdrop & immersive dark-mode synchronization.
//!
//! Uses direct Win32 `dwmapi.dll` FFI so no additional Cargo dependencies are
//! required and `--locked` offline builds remain untouched. On Windows 10 (where
//! Mica attributes are unsupported), calls fail gracefully without affecting
//! window creation or rendering.

#[cfg(any(target_os = "windows", test))]
fn is_allowed_main_navigation(raw_url: &str, dev_url: Option<&tauri::Url>) -> bool {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return true;
    }
    let Ok(url) = tauri::Url::parse(trimmed) else {
        return false;
    };
    let path = url.path();
    let is_entry_path = path.is_empty() || path == "/" || path == "/index.html";
    if !is_entry_path {
        return false;
    }
    if matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|h| h.eq_ignore_ascii_case("tauri.localhost"))
    {
        return true;
    }
    if url.scheme() == "tauri"
        && url.host_str().is_some_and(|h| h.eq_ignore_ascii_case("localhost"))
    {
        return true;
    }
    if let Some(dev) = dev_url {
        if url.origin() == dev.origin() {
            return true;
        }
    }
    false
}

#[cfg(target_os = "windows")]
mod imp {
    use super::is_allowed_main_navigation;
    use std::ffi::c_void;
    use tauri::{AppHandle, Manager, Window};
    use webview2_com::{take_pwstr, NavigationStartingEventHandler};

    #[repr(C)]
    struct Margins {
        cx_left_width: i32,
        cx_right_width: i32,
        cy_top_height: i32,
        cy_bottom_height: i32,
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmExtendFrameIntoClientArea(hwnd: *mut c_void, margins: *const Margins) -> i32;
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            attribute: u32,
            value: *const c_void,
            size: u32,
        ) -> i32;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    const DWMWA_MICA_EFFECT_LEGACY: u32 = 1029;

    const DWMWCP_ROUND: u32 = 2;
    const DWMSBT_MAINWINDOW: u32 = 2; // Windows 11 22H2+ Mica

    fn apply_backdrop(hwnd: *mut c_void, dark: bool) {
        let margins = Margins {
            cx_left_width: -1,
            cx_right_width: -1,
            cy_top_height: -1,
            cy_bottom_height: -1,
        };
        unsafe {
            let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);

            let corner = DWMWCP_ROUND;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corner as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );

            let dark_flag: i32 = if dark { 1 } else { 0 };
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                (&dark_flag as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            );

            let backdrop = DWMSBT_MAINWINDOW;
            let hr = DwmSetWindowAttribute(
                hwnd,
                DWMWA_SYSTEMBACKDROP_TYPE,
                (&backdrop as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            if hr != 0 {
                // Fallback for Windows 11 21H2 builds prior to DWMSBT_MAINWINDOW.
                let enable_mica: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_MICA_EFFECT_LEGACY,
                    (&enable_mica as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }
    }

    fn harden_main_webview(window: &Window) {
        let app = window.app_handle();
        let dev_url = app.config().build.dev_url.clone();
        let Some(webview) = app.get_webview("main") else {
            return;
        };
        let _ = webview.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else {
                return;
            };
            let _ = core.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut raw_uri = Default::default();
                        if args.Uri(&mut raw_uri).is_ok() {
                            let uri = take_pwstr(raw_uri);
                            if !is_allowed_main_navigation(&uri, dev_url.as_ref()) {
                                tracing::warn!(
                                    "Blocked unexpected main webview top-level navigation: {}",
                                    uri
                                );
                                let _ = args.SetCancel(true);
                            }
                        }
                    }
                    Ok(())
                })),
                &mut Default::default(),
            );
        });
    }

    pub fn install(window: &Window) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
        apply_backdrop(hwnd, false);
        harden_main_webview(window);
        Ok(())
    }

    pub fn set_shell_state(app: &AppHandle, dark: bool) -> Result<(), String> {
        let Some(window) = crate::app::main_window::get(app) else {
            return Ok(());
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
        apply_backdrop(hwnd, dark);
        Ok(())
    }
}

#[cfg(target_os = "windows")]
pub fn install(window: &tauri::Window) -> Result<(), String> {
    imp::install(window)
}

#[tauri::command]
pub fn set_windows_shell_state(app: tauri::AppHandle, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        imp::set_shell_state(&app, dark)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, dark);
        Ok(())
    }
}

#[cfg(any(target_os = "windows", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WindowBounds {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[cfg(any(target_os = "windows", test))]
fn expand_workbench_bounds(
    window: WindowBounds,
    work_area: WindowBounds,
    extra_width: i32,
) -> Option<WindowBounds> {
    let width = window.width.saturating_add(extra_width).min(work_area.width);
    if width <= window.width {
        return None;
    }
    let right = work_area.x.saturating_add(work_area.width);
    let x = window.x.clamp(work_area.x, right.saturating_sub(width));
    Some(WindowBounds { x, width, ..window })
}

#[cfg(target_os = "windows")]
fn resize_for_workbench(window: &tauri::Window, open: bool, panel_width: u32) -> Result<(), String> {
    use std::sync::Mutex;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
    };

    static EXPANSION: Mutex<Option<(WindowBounds, WindowBounds)>> = Mutex::new(None);
    let mut saved = EXPANSION.lock().map_err(|error| error.to_string())?;
    let fixed = window.is_fullscreen().map_err(|error| error.to_string())?
        || window.is_maximized().map_err(|error| error.to_string())?
        || window.is_minimized().map_err(|error| error.to_string())?
        || !window.is_resizable().map_err(|error| error.to_string())?;
    if fixed {
        if !open {
            saved.take();
        }
        return Ok(());
    }
    let hwnd = HWND(window.hwnd().map_err(|error| error.to_string())?.0);
    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(|error| error.to_string())?;
    let current = WindowBounds {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    };
    let move_window = |bounds: WindowBounds| unsafe {
        SetWindowPos(
            hwnd, HWND::default(), bounds.x, bounds.y, bounds.width, bounds.height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    }.map_err(|error| error.to_string());

    if open {
        if saved.is_some() {
            return Ok(());
        }
        let Some(monitor) = window.current_monitor().map_err(|error| error.to_string())? else {
            return Ok(());
        };
        let area = monitor.work_area();
        let factor = window.scale_factor().map_err(|error| error.to_string())?;
        let extra_width = (f64::from(panel_width.clamp(360, 1200) + 8) * factor).round() as i32;
        let work_area = WindowBounds {
            x: area.position.x,
            y: area.position.y,
            width: area.size.width as i32,
            height: area.size.height as i32,
        };
        if let Some(target) = expand_workbench_bounds(current, work_area, extra_width) {
            move_window(target)?;
            *saved = Some((current, target));
        }
    } else if let Some((original, expanded)) = saved.take() {
        // Do not undo user moves, resizes, or display changes made while the panel was open.
        if current == expanded {
            move_window(original)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn set_windows_workbench_open(
    main: tauri::Webview,
    open: bool,
    panel_width: u32,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if main.label() != "main" || main.window().label() != "main" {
            return Err("Workbench resizing is only available in the main window".into());
        }
        let window = main.window();
        let (send, receive) = tokio::sync::oneshot::channel();
        main.run_on_main_thread(move || {
            let _ = send.send(resize_for_workbench(&window, open, panel_width));
        }).map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (main, open, panel_width);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{expand_workbench_bounds, is_allowed_main_navigation, WindowBounds};

    #[test]
    fn workbench_grows_right_and_preserves_height_when_the_monitor_has_room() {
        let original = WindowBounds { x: 100, y: 80, width: 1380, height: 820 };
        let area = WindowBounds { x: 0, y: 0, width: 2560, height: 1400 };
        assert_eq!(
            expand_workbench_bounds(original, area, 488),
            Some(WindowBounds { width: 1868, ..original }),
        );
    }

    #[test]
    fn workbench_respects_right_edge_negative_monitor_origin_and_full_width() {
        let area = WindowBounds { x: -1920, y: 0, width: 1920, height: 1040 };
        let original = WindowBounds { x: -1420, y: 80, width: 1380, height: 820 };
        assert_eq!(
            expand_workbench_bounds(original, area, 600),
            Some(WindowBounds { x: -1920, width: 1920, ..original }),
        );
        assert_eq!(
            expand_workbench_bounds(WindowBounds { x: area.x, width: area.width, ..original }, area, 488),
            None,
        );
    }

    #[test]
    fn blocks_main_webview_escape_while_allowing_spa_root() {
        let dev = tauri::Url::parse("http://localhost:1420/").unwrap();
        assert!(is_allowed_main_navigation("about:blank", Some(&dev)));
        assert!(is_allowed_main_navigation("http://tauri.localhost/", Some(&dev)));
        assert!(is_allowed_main_navigation("https://tauri.localhost/index.html?overlay=1", Some(&dev)));
        assert!(is_allowed_main_navigation("http://localhost:1420/", Some(&dev)));
        assert!(!is_allowed_main_navigation(
            "http://tauri.localhost/C:/Users/yu536/harmony/screenshots/desktop_20261126_2.png",
            Some(&dev)
        ));
        assert!(!is_allowed_main_navigation("file:///C:/Users/yu536/test.png", Some(&dev)));
        assert!(!is_allowed_main_navigation("https://example.com/image.png", Some(&dev)));
    }
}
