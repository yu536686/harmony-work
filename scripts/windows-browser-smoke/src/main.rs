#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "../../../src-tauri/src/commands/workbench_browser.rs"]
mod workbench_browser;

use serde_json::{json, Value};
use std::{io::{Read, Write}, net::TcpListener};
use tauri::Manager;

#[tauri::command]
fn legacy_window(window: tauri::WebviewWindow) -> String {
    window.label().to_string()
}

#[tauri::command]
fn fixture_address(app: tauri::AppHandle) -> String {
    app.state::<String>().inner().clone()
}

#[tauri::command]
async fn native_state(app: tauri::AppHandle, tab: String) -> Result<Value, String> {
    let Some(view) = app.get_webview(&format!("workbench-tab-{tab}")) else {
        return Ok(Value::Null);
    };
    let scale = view.window().scale_factor().map_err(|e| e.to_string())?;
    let bounds = view.bounds().map_err(|e| e.to_string())?;
    let pos = bounds.position.to_physical::<i32>(scale);
    let size = bounds.size.to_physical::<u32>(scale);
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        let visible = unsafe {
            let mut visible = Default::default();
            platform.controller().IsVisible(&mut visible).map(|_| visible.as_bool())
        };
        let _ = tx.send(visible.map_err(|e| e.to_string()));
    }).map_err(|e| e.to_string())?;
    let visible = rx.await.map_err(|e| e.to_string())??;
    Ok(json!({ "visible": visible, "bounds": [pos.x, pos.y, size.width as i32, size.height as i32] }))
}

#[tauri::command]
fn resize_main(app: tauri::AppHandle) -> Result<(), String> {
    app.get_window("main").ok_or("missing window")?
        .set_size(tauri::PhysicalSize::new(1250, 800)).map_err(|e| e.to_string())
}

#[tauri::command]
fn report(app: tauri::AppHandle, result: Value) -> Result<(), String> {
    let path = std::env::var_os("HARMONY_WORKBENCH_SMOKE_REPORT").ok_or("missing report path")?;
    std::fs::write(path, serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    app.exit(if result["ok"] == true { 0 } else { 1 });
    Ok(())
}

fn main() {
    let socket = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let url = format!("http://{}/", socket.local_addr().unwrap());
    std::thread::spawn(move || {
        for mut connection in socket.incoming().flatten() {
            let _ = connection.set_read_timeout(Some(std::time::Duration::from_secs(1)));
            let _ = connection.read(&mut [0; 2048]);
            let body = "<title>Harmony Native Test</title><h1>Top-level only</h1>";
            let _ = write!(connection, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nContent-Security-Policy: frame-ancestors 'none'\r\nConnection: close\r\n\r\n{}", body.len(), body);
        }
    });
    tauri::Builder::default()
        .manage(url)
        .invoke_handler(tauri::generate_handler![
            legacy_window, fixture_address, native_state, resize_main, report,
            workbench_browser::sync_workbench_browser,
            workbench_browser::control_workbench_browser,
            workbench_browser::open_workbench_browser,
        ])
        .run(tauri::generate_context!())
        .unwrap();
}
