//! Native Windows 11 DWM Mica backdrop & immersive dark-mode synchronization.
//!
//! Uses direct Win32 `dwmapi.dll` FFI so no additional Cargo dependencies are
//! required and `--locked` offline builds remain untouched. On Windows 10 (where
//! Mica attributes are unsupported), calls fail gracefully without affecting
//! window creation or rendering.

#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use tauri::{AppHandle, Window};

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

    pub fn install(window: &Window) -> Result<(), String> {
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
        apply_backdrop(hwnd, false);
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
