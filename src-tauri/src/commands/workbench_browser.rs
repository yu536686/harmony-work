#[cfg(any(windows, test))]
fn is_preview_url(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    matches!(url.scheme(), "http" | "https")
        && !host.is_empty()
        && !host.ends_with(".localhost")
        && url.username().is_empty()
        && url.password().is_none()
        && !dev_url.is_some_and(|dev| dev.origin() == url.origin())
}

#[derive(serde::Deserialize)]
pub struct PaneBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(serde::Deserialize)]
pub struct BrowserSurface {
    tab: String,
    url: String,
    bounds: PaneBounds,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserControl {
    Back,
    Forward,
    Reload,
    Stop,
    Close,
}

#[tauri::command]
pub async fn sync_workbench_browser(
    main: tauri::Webview,
    surface: Option<BrowserSurface>,
) -> Result<(), String> {
    #[cfg(windows)]
    return embedded::sync(main, surface).await;
    #[cfg(not(windows))]
    {
        if let Some(surface) = surface {
            let PaneBounds { x, y, width, height } = surface.bounds;
            let _ = (surface.tab, surface.url, x, y, width, height);
        }
        let _ = main;
        Err("Native browser pane is only available on Windows.".into())
    }
}

#[tauri::command]
pub async fn control_workbench_browser(
    main: tauri::Webview,
    tab: String,
    control: BrowserControl,
) -> Result<(), String> {
    #[cfg(windows)]
    return embedded::control(main, tab, control).await;
    #[cfg(not(windows))]
    {
        let _ = (main, tab, control);
        Err("Native browser pane is only available on Windows.".into())
    }
}

fn require_main_webview(main: &tauri::Webview) -> Result<(), String> {
    // A window with a browser child is no longer a Tauri WebviewWindow.
    if main.label() != "main" || main.window().label() != "main" {
        return Err("Only the main app webview can manage browser tabs.".into());
    }
    Ok(())
}

#[cfg(windows)]
mod embedded {
    use super::{is_preview_url, require_main_webview, BrowserControl, BrowserSurface, PaneBounds};
    use serde::Serialize;
    use std::collections::HashMap;
    use tauri::{
        webview::{NewWindowResponse, WebviewBuilder},
        AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Rect, Url, Webview, WebviewUrl,
        Window,
    };
    use tokio::sync::{oneshot, Mutex};
    use webview2_com::{
        take_pwstr, DocumentTitleChangedEventHandler, HistoryChangedEventHandler,
        Microsoft::Web::WebView2::Win32::ICoreWebView2, NavigationCompletedEventHandler,
        NavigationStartingEventHandler, NewWindowRequestedEventHandler, SourceChangedEventHandler,
    };

    const EVENT: &str = "workbench-browser-event";
    const MAX_TABS: usize = 12;
    static PANE: Mutex<Option<Pane>> = Mutex::const_new(None);

    #[derive(Default)]
    struct Pane {
        tabs: HashMap<String, (Webview, Url)>,
        visible: Option<String>,
    }

    fn validate_tab(tab: &str) -> Result<(), String> {
        uuid::Uuid::parse_str(tab)
            .map(|_| ())
            .map_err(|_| "Invalid browser tab.".into())
    }

    fn rect(main: &Window, bounds: PaneBounds) -> Result<Rect, String> {
        let client = main.inner_size().map_err(|error| error.to_string())?;
        let x = bounds.x.max(0).min(i32::try_from(client.width).unwrap_or(i32::MAX));
        let y = bounds.y.max(0).min(i32::try_from(client.height).unwrap_or(i32::MAX));
        let width = bounds.width.min(client.width.saturating_sub(x as u32));
        let height = bounds.height.min(client.height.saturating_sub(y as u32));
        if width < 8 || height < 8 {
            return Err("Browser viewport is too small.".into());
        }
        Ok(Rect {
            position: PhysicalPosition::new(x, y).into(),
            size: PhysicalSize::new(width, height).into(),
        })
    }

    pub(super) async fn sync(
        main: Webview,
        surface: Option<BrowserSurface>,
    ) -> Result<(), String> {
        require_main_webview(&main)?;
        let mut state = PANE.lock().await;
        let pane = state.get_or_insert_with(Pane::default);
        let desired = surface.as_ref().map(|surface| surface.tab.as_str());
        if pane.visible.as_deref() != desired {
            if let Some((view, _)) = pane.visible.take().and_then(|id| pane.tabs.get(&id)) {
                view.hide().map_err(|error| error.to_string())?;
            }
        }
        let Some(surface) = surface else { return Ok(()) };
        validate_tab(&surface.tab)?;
        let app = main.app_handle();
        let dev_url = app.config().build.dev_url.clone();
        let target = Url::parse(&surface.url)
            .ok()
            .filter(|url| is_preview_url(url, dev_url.as_ref()))
            .ok_or_else(|| "浏览器只支持有效的 HTTP 或 HTTPS 网页。".to_string())?;
        let window = main.window();
        let bounds = rect(&window, surface.bounds)?;
        if let Some((view, requested)) = pane.tabs.get_mut(&surface.tab) {
            view.set_bounds(bounds).map_err(|error| error.to_string())?;
            if *requested != target {
                view.navigate(target.clone()).map_err(|error| error.to_string())?;
                *requested = target;
            }
            if pane.visible.as_deref() != Some(&surface.tab) {
                view.show().map_err(|error| error.to_string())?;
            }
        } else {
            if pane.tabs.len() >= MAX_TABS {
                return Err("请先关闭一些网页标签。".into());
            }
            let profile = app.path().app_cache_dir().map_err(|error| error.to_string())?
                .join("workbench-browser-pane");
            let navigation_origin = dev_url.clone();
            let builder = WebviewBuilder::new(
                format!("workbench-tab-{}", surface.tab),
                WebviewUrl::External(Url::parse("about:blank").expect("blank URL")),
            )
            .focused(false)
            .data_directory(profile)
            .incognito(true)
            .devtools(false)
            .on_navigation(move |url| url.as_str() == "about:blank" || is_preview_url(url, navigation_origin.as_ref()))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false);
            let view = window.add_child(builder, bounds.position, bounds.size)
                .map_err(|error| error.to_string())?;
            let result = async {
                wire_events(&view, app.clone(), surface.tab.clone(), dev_url).await?;
                view.navigate(target.clone()).map_err(|error| error.to_string())
            }.await;
            if let Err(error) = result {
                let _ = view.close();
                return Err(error);
            }
            pane.tabs.insert(surface.tab.clone(), (view, target));
        }
        pane.visible = Some(surface.tab);
        Ok(())
    }

    pub(super) async fn control(main: Webview, tab: String, control: BrowserControl) -> Result<(), String> {
        require_main_webview(&main)?;
        validate_tab(&tab)?;
        let mut state = PANE.lock().await;
        let pane = state.get_or_insert_with(Pane::default);
        if matches!(control, BrowserControl::Close) {
            if let Some((view, _)) = pane.tabs.get(&tab) {
                view.close().map_err(|error| error.to_string())?;
                pane.tabs.remove(&tab);
            }
            if pane.visible.as_deref() == Some(&tab) {
                pane.visible = None;
            }
            return Ok(());
        }
        if pane.visible.as_deref() != Some(&tab) {
            return Err("Browser tab is not visible.".into());
        }
        let (view, _) = pane.tabs.get(&tab).ok_or("Browser tab is unavailable.")?;
        let (tx, rx) = oneshot::channel();
        view.with_webview(move |platform| {
            let result = unsafe {
                platform.controller().CoreWebView2().and_then(|core| match control {
                    BrowserControl::Back => core.GoBack(),
                    BrowserControl::Forward => core.GoForward(),
                    BrowserControl::Reload => core.Reload(),
                    BrowserControl::Stop => core.Stop(),
                    BrowserControl::Close => Ok(()),
                })
            };
            let _ = tx.send(result.map_err(|error| error.to_string()));
        }).map_err(|error| error.to_string())?;
        await_controller(rx).await
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct BrowserEvent<'a> {
        tab: &'a str,
        phase: &'a str,
        url: String,
        title: String,
        can_go_back: bool,
        can_go_forward: bool,
        error: Option<i32>,
    }

    fn snapshot(app: &AppHandle, tab: &str, phase: &str, core: &ICoreWebView2, error: Option<i32>) {
        let (mut source, mut title, mut back, mut forward) = Default::default();
        unsafe {
            let _ = core.Source(&mut source);
            let _ = core.DocumentTitle(&mut title);
            let _ = core.CanGoBack(&mut back);
            let _ = core.CanGoForward(&mut forward);
        }
        let url = take_pwstr(source);
        let title = take_pwstr(title).chars().take(160).collect();
        let _ = app.emit_to("main", EVENT, BrowserEvent {
            tab, phase, url, title, can_go_back: back.as_bool(),
            can_go_forward: forward.as_bool(), error,
        });
    }

    async fn await_controller(rx: oneshot::Receiver<Result<(), String>>) -> Result<(), String> {
        tokio::time::timeout(std::time::Duration::from_secs(5), rx)
            .await.map_err(|_| "Browser controller timed out.".to_string())?
            .map_err(|_| "Browser controller is unavailable.".to_string())?
    }

    async fn wire_events(view: &Webview, app: AppHandle, tab: String, dev_url: Option<Url>) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        view.with_webview(move |platform| {
            let result = (|| unsafe {
                let core = platform.controller().CoreWebView2()?;
                let settings = core.Settings()?;
                settings.SetIsWebMessageEnabled(false)?;
                settings.SetAreHostObjectsAllowed(false)?;
                let app_started = app.clone();
                let tab_started = tab.clone();
                core.add_NavigationStarting(&NavigationStartingEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender { snapshot(&app_started, &tab_started, "loading", &sender, None); }
                    Ok(())
                })), &mut Default::default())?;
                let app_complete = app.clone();
                let tab_complete = tab.clone();
                core.add_NavigationCompleted(&NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                    if let (Some(sender), Some(args)) = (sender, args) {
                        let mut success = Default::default();
                        let mut status = Default::default();
                        args.IsSuccess(&mut success)?;
                        args.WebErrorStatus(&mut status)?;
                        let cancelled = status == webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED;
                        snapshot(&app_complete, &tab_complete, "done", &sender, (!success.as_bool() && !cancelled).then_some(status.0));
                    }
                    Ok(())
                })), &mut Default::default())?;
                let app_history = app.clone();
                let tab_history = tab.clone();
                core.add_HistoryChanged(&HistoryChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender { snapshot(&app_history, &tab_history, "state", &sender, None); }
                    Ok(())
                })), &mut Default::default())?;
                let app_source = app.clone();
                let tab_source = tab.clone();
                core.add_SourceChanged(&SourceChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender { snapshot(&app_source, &tab_source, "state", &sender, None); }
                    Ok(())
                })), &mut Default::default())?;
                let app_title = app.clone();
                let tab_title = tab.clone();
                core.add_DocumentTitleChanged(&DocumentTitleChangedEventHandler::create(Box::new(move |sender, _| {
                    if let Some(sender) = sender { snapshot(&app_title, &tab_title, "state", &sender, None); }
                    Ok(())
                })), &mut Default::default())?;
                core.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        args.SetHandled(true)?;
                        let mut user = Default::default();
                        args.IsUserInitiated(&mut user)?;
                        if user.as_bool() {
                            let mut raw = Default::default();
                            args.Uri(&mut raw)?;
                            let url = take_pwstr(raw);
                            if Url::parse(&url).ok().is_some_and(|url| is_preview_url(&url, dev_url.as_ref())) {
                                let _ = app.emit_to("main", EVENT, BrowserEvent {
                                    tab: &tab, phase: "new_tab", url, title: String::new(),
                                    can_go_back: false, can_go_forward: false, error: None,
                                });
                            }
                        }
                    }
                    Ok(())
                })), &mut Default::default())?;
                Ok::<_, webview2_com::Error>(())
            })();
            let _ = tx.send(result.map_err(|error| error.to_string()));
        }).map_err(|error| error.to_string())?;
        await_controller(rx).await
    }
}

#[tauri::command]
pub async fn open_workbench_browser(main: tauri::Webview, url: String) -> Result<(), String> {
    require_main_webview(&main)?;
    #[cfg(windows)]
    {
        use tauri::{webview::NewWindowResponse, Manager, WebviewUrl, WebviewWindowBuilder};

        let app = main.app_handle();
        let dev_url = app.config().build.dev_url.clone();
        let target = tauri::Url::parse(&url)
            .ok()
            .filter(|target| is_preview_url(target, dev_url.as_ref()))
            .ok_or_else(|| "浏览器只支持有效的 HTTP 或 HTTPS 网页。".to_string())?;
        const LABEL: &str = "workbench-web-preview";
        if let Some(preview) = app.get_webview_window(LABEL) {
            preview
                .navigate(target)
                .map_err(|error| error.to_string())?;
            preview.show().map_err(|error| error.to_string())?;
            return preview.set_focus().map_err(|error| error.to_string());
        }
        let profile_dir = app
            .path()
            .app_cache_dir()
            .map_err(|error| error.to_string())?
            .join("workbench-browser");
        // A top-level page with a separate profile and no remote app capabilities.
        WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(target))
            .title("Harmony Work - 网页预览")
            .inner_size(1100.0, 760.0)
            .min_inner_size(520.0, 420.0)
            .center()
            .data_directory(profile_dir)
            .incognito(true)
            .devtools(false)
            .on_navigation(move |url| is_preview_url(url, dev_url.as_ref()))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .build()
            .map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("Native web preview is available on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_allows_web_content_outside_the_app_origin() {
        let dev = tauri::Url::parse("http://localhost:1420/").unwrap();
        let allowed = |raw| is_preview_url(&tauri::Url::parse(raw).unwrap(), Some(&dev));
        for url in [
            "https://www.omegawatches.cn/watch",
            "http://localhost:8080/",
        ] {
            assert!(allowed(url));
        }
        for url in [
            "file:///C:/Windows",
            "javascript:alert(1)",
            "http://tauri.localhost",
            "https://artifact-preview.localhost.",
            "http://localhost:1420/settings",
            "https://user:pass@example.com/",
        ] {
            assert!(!allowed(url));
        }
    }
}
