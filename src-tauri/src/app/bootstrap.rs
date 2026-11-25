//! Tauri app bootstrap.
//!
//! This is the Desktop host's main entry point. It glues everything
//! together at process start:
//! - initialise logging + crash reporter
//! - decide whether to allow multiple instances
//! - build the Tauri `Builder`, install plugins, register state
//! - spawn the long-running background loops (IM inbound, heartbeat,
//!   Koi patrol, startup skill sync, startup Koi seed, stale-state
//!   recovery)
//! - register all `tauri::command` entry points via `generate_handler!`
//!
//! Extracted from the old monolithic `desktop_app.rs`; no behaviour
//! changes vs. that file — only the helper functions were moved out to
//! [`super::logging`], [`super::markers`] and [`super::headless`].

#[cfg(debug_assertions)]
use crate::codex_runtime::background::{run_codex_background, CodexBackgroundOptions};
use crate::scheduler;
use crate::{commands, gateway, store};
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tracing::info;
use uuid::Uuid;

use super::logging::{init_logging, install_crash_reporter};
use super::markers::{extract_send_marker, guess_mime_from_path};

fn build_im_session_title(msg: &gateway::InboundMessage) -> String {
    let label = if msg.is_group {
        msg.group_name
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .or(msg.sender_name.as_deref())
            .unwrap_or(&msg.sender)
    } else {
        msg.sender_name.as_deref().unwrap_or(&msg.sender)
    };
    format!("{} · {}", msg.channel, label)
}

fn build_new_im_session_id(msg: &gateway::InboundMessage) -> String {
    format!("im_{}_{}", msg.channel, Uuid::new_v4())
}

#[cfg(debug_assertions)]
fn runtime_env(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

async fn interrupt_codex_background(app: &tauri::AppHandle, session_id: &str) -> bool {
    match app.try_state::<crate::codex_runtime::service::CodexRuntimeState>() {
        Some(runtime) => runtime.interrupt_headless(session_id).await,
        None => false,
    }
}

async fn resolve_or_create_im_binding(
    db: &Arc<tokio::sync::Mutex<store::Database>>,
    msg: &gateway::InboundMessage,
) -> Result<store::db::ImSessionBinding, String> {
    let source = format!("im_{}", msg.channel);
    let title = build_im_session_title(msg);
    let binding_key = msg.binding_key();
    let external_conversation_key = msg.effective_conversation_key();
    let routing_state_json = msg
        .routing_state
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| e.to_string())?;

    let db_lock = db.lock().await;
    let session_id = if let Some(existing) = db_lock
        .get_im_session_binding(&binding_key)
        .map_err(|e| e.to_string())?
    {
        existing.session_id
    } else {
        build_new_im_session_id(msg)
    };

    let _ = db_lock
        .ensure_im_session(&session_id, &title, &source)
        .map_err(|e| e.to_string())?;
    let _ = db_lock.rename_session(&session_id, &title);

    db_lock
        .upsert_im_session_binding(&store::db::ImSessionBindingUpsert {
            binding_key,
            channel: msg.channel.clone(),
            external_conversation_key,
            session_id,
            peer_id: msg.sender.clone(),
            peer_name: msg.sender_name.clone(),
            is_group: msg.is_group,
            group_name: msg.group_name.clone(),
            latest_reply_target: msg.reply_target.clone(),
            routing_state_json,
        })
        .map_err(|e| e.to_string())
}

async fn resolve_im_outbound_route(
    db: &Arc<tokio::sync::Mutex<store::Database>>,
    session_id: &str,
    channel: &str,
    fallback_recipient: &str,
    fallback_routing_state: Option<Value>,
) -> (String, Option<Value>) {
    let db_lock = db.lock().await;
    match db_lock.get_im_session_binding_by_session(session_id, channel) {
        Ok(Some(binding)) => {
            let recipient = if binding.latest_reply_target.trim().is_empty() {
                fallback_recipient.to_string()
            } else {
                binding.latest_reply_target
            };
            let routing_state = binding
                .routing_state_json
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok())
                .or(fallback_routing_state);
            (recipient, routing_state)
        }
        _ => (fallback_recipient.to_string(), fallback_routing_state),
    }
}

/// Run the headless agent for a single inbound message and send the reply
/// back through the IM gateway.  This is the shared body used by both
/// cancel-mode and queue-mode processing.
async fn run_im_agent_and_send_reply(
    state_ref: &store::AppState,
    gw: &gateway::GatewayManager,
    session_id: &str,
    msg: &gateway::InboundMessage,
) {
    let response = crate::codex_runtime::background::run_codex_background(
        state_ref,
        session_id,
        &msg.content,
        msg.media.clone(),
        &msg.channel,
        crate::codex_runtime::background::CodexBackgroundOptions {
            session_title: msg.sender_name.clone(),
            session_source: Some(format!("im:{}", msg.channel)),
            extra_context: Some(format!(
                "这是来自 {} 的 IM 入站消息。直接处理用户目标；需要回传文件时，在最终回复中保留 SEND_FILE:绝对路径 标记。",
                msg.channel
            )),
            ..Default::default()
        },
    )
    .await;

    if let Err(e) = &response {
        tracing::warn!("codex exec returned error for {}: {}", session_id, e);
        let language = state_ref.settings.lock().await.language.clone();
        let error_summary = e
            .replace(['\r', '\n'], " ")
            .chars()
            .take(280)
            .collect::<String>();
        let error_reply = if language == "zh" {
            format!("小亨暂时无法完成这条消息。原因：{error_summary}")
        } else {
            format!("Xiaoheng could not complete this message. Reason: {error_summary}")
        };
        let (recipient, routing_state) = resolve_im_outbound_route(
            &state_ref.db,
            session_id,
            &msg.channel,
            &msg.reply_target,
            msg.routing_state.clone(),
        )
        .await;
        let outbound = gateway::OutboundMessage {
            channel: msg.channel.clone(),
            recipient,
            content: error_reply.clone(),
            reply_to: Some(msg.id.clone()),
            media: None,
            routing_state,
        };
        if let Err(send_error) = gw.send(&outbound).await {
            tracing::warn!(
                "Failed to send IM execution error via {}: {}",
                msg.channel,
                send_error
            );
        }
        {
            let db = state_ref.db.lock().await;
            let _ = db.append_message(session_id, "assistant", &error_reply);
        }
        let _ = state_ref.app_handle.emit("im_session_done", session_id);
        return;
    }

    let reply_text = match response {
        Ok(output) => output.final_message,
        Err(_) => unreachable!("handled above"),
    };

    let (clean_text, file_path) = extract_send_marker(&reply_text);

    let media = file_path.and_then(|p| match std::fs::read(&p) {
        Ok(data) => {
            let mime = guess_mime_from_path(&p);
            let filename = std::path::Path::new(&p)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "file".to_string());
            info!(
                "extract_send_marker: read {} bytes from '{}', mime={}",
                data.len(),
                p,
                mime
            );
            Some(gateway::MediaAttachment {
                media_type: mime,
                url: None,
                data: Some(data),
                filename: Some(filename),
            })
        }
        Err(e) => {
            tracing::warn!("extract_send_marker: failed to read file '{}': {}", p, e);
            None
        }
    });

    let (recipient, routing_state) = resolve_im_outbound_route(
        &state_ref.db,
        session_id,
        &msg.channel,
        &msg.reply_target,
        msg.routing_state.clone(),
    )
    .await;

    let outbound = gateway::OutboundMessage {
        channel: msg.channel.clone(),
        recipient: recipient.clone(),
        content: clean_text,
        reply_to: Some(msg.id.clone()),
        media,
        routing_state,
    };
    info!(
        "Sending IM reply via channel={} recipient={} len={}",
        msg.channel,
        recipient,
        outbound.content.len()
    );
    match gw.send(&outbound).await {
        Ok(()) => info!("IM reply sent successfully via {}", msg.channel),
        Err(e) => tracing::warn!("Failed to send IM reply via {}: {}", msg.channel, e),
    }
}

/// Open a local file or directory with the system default application.
/// Open a validated URL or local path using the platform's native association.
#[tauri::command]
pub(crate) fn open_path(path: String) -> Result<(), String> {
    super::external_open::open(&path)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    run_impl();
}

fn should_register_single_instance(allow_multiple_instances: bool, debug_build: bool) -> bool {
    !allow_multiple_instances && !debug_build
}

fn run_impl() {
    let _log_guard = init_logging();
    install_crash_reporter();
    let config_path = store::settings::Settings::default_config_path();
    let allow_multiple = store::settings::Settings::load(&config_path)
        .map(|s| s.allow_multiple_instances)
        .unwrap_or(false);

    let mut builder = tauri::Builder::default()
        .register_uri_scheme_protocol("harmony-preview", |_ctx, request| {
            crate::commands::artifact_preview::serve_html_preview(request)
        })
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init());

    if cfg!(any(
        all(target_os = "windows", target_arch = "x86_64"),
        target_os = "macos"
    )) {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    if should_register_single_instance(allow_multiple, cfg!(debug_assertions)) {
        builder = builder.plugin(
            tauri_plugin_single_instance::Builder::new()
                .callback(|app, _args, _cwd| {
                    if let Some(win) = super::main_window::get(app) {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                })
                .build(),
        );
    }

    builder
        .setup(move |app| {
            let app_handle = app.handle().clone();

            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = crate::mac_native_shell::install(&window) {
                    tracing::warn!("Could not install macOS native shell: {error}");
                }
            }

            #[cfg(target_os = "windows")]
            if let Some(window) = super::main_window::get(&app_handle) {
                if let Err(error) = crate::windows_native_shell::install(&window) {
                    tracing::warn!("Could not install Windows Mica shell: {error}");
                }
            }

            let app_data_dir = app_handle
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from(".xiaoheng"));
            let codex_runtime = crate::codex_runtime::service::CodexRuntimeState::new(&app_data_dir)?;

            let state = tauri::async_runtime::block_on(async {
                let scheduler = scheduler::CronScheduler::new().await?;
                scheduler.start().await?;
                store::AppState::new_sync(&app_handle, scheduler)
            })?;
            {
                let workspace_root = tauri::async_runtime::block_on(async {
                    state.settings.lock().await.workspace_root.clone()
                });
                if let Err(error) = crate::commands::platform::system::ensure_workspace_shortcut(&workspace_root) {
                    tracing::warn!("Workspace shortcut setup failed: {}", error);
                }
            }
            tauri::async_runtime::block_on(async {
                let settings = state.settings.lock().await;
                codex_runtime.configure_credentials(&settings).await;
            });
            app.manage(codex_runtime);
            let managed = state.clone();
            app.manage(managed);
            crate::codex_runtime::im_bridge::spawn_im_bridge_worker(
                state.clone(),
                app_data_dir.clone(),
            );

            {
                let db = tauri::async_runtime::block_on(state.db.lock());
                let tasks = db.list_tasks().unwrap_or_default();
                drop(db);
                tauri::async_runtime::block_on(async {
                    for task in tasks {
                        if task.status == "active" {
                            commands::chat::scheduler::register_task_job(&state, &task).await;
                        }
                    }
                    let _ = commands::chat::scheduler::ensure_memory_consolidation_task(
                        tauri::Manager::state(&app_handle),
                        None,
                    )
                    .await;
                });
            }

            {
                let gateway = state.gateway.clone();
                let db = state.db.clone();
                let settings = state.settings.clone();
                let plan_state = state.plan_state.clone();
                let cancel_flags = state.cancel_flags.clone();
                let confirm_resp = state.confirmation_responses.clone();
                let interactive_resp = state.interactive_responses.clone();
                let app_h = app_handle.clone();
                let sched = state.scheduler.clone();
                let coordination_heartbeat_cursor = state.coordination_heartbeat_cursor.clone();
                let terminals = state.terminals.clone();
                let file_watchers = state.file_watchers.clone();
                let lsp_manager = state.lsp_manager.clone();
                let confirm_flags = state.confirm_flags.clone();
                let im_session_locks: std::sync::Arc<
                    tokio::sync::Mutex<
                        std::collections::HashMap<
                            String,
                            std::sync::Arc<tokio::sync::Mutex<()>>,
                        >,
                    >,
                > = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
                let im_message_queues: std::sync::Arc<
                    tokio::sync::Mutex<
                        std::collections::HashMap<String, Vec<gateway::InboundMessage>>,
                    >,
                > = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
                let im_processing: std::sync::Arc<
                    tokio::sync::Mutex<std::collections::HashMap<String, bool>>,
                > = std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
                let scheduled_job_ids = state.scheduled_job_ids.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(mut rx) = gateway.take_receiver().await {
                        info!("Gateway inbound consumer started");
                        while let Some(msg) = rx.recv().await {
                            let preview: String = msg.content.chars().take(80).collect();
                            info!(
                                "Inbound IM message from {} via {}: {}",
                                msg.sender,
                                msg.channel,
                                preview
                            );

                            let auto_minimal_mode = {
                                let settings = settings.lock().await;
                                settings.im_auto_minimal_mode
                            };
                            if auto_minimal_mode {
                                if let Err(e) = crate::commands::platform::window::enter_unattended_im_mode(
                                    &app_h,
                                    &store::AppState {
                                        db: db.clone(),
                                        settings: settings.clone(),
                                        plan_state: plan_state.clone(),
                                        cancel_flags: cancel_flags.clone(),
                                        confirmation_responses: confirm_resp.clone(),
                                        interactive_responses: interactive_resp.clone(),
                                        app_handle: app_h.clone(),
                                        scheduler: sched.clone(),
                                        scheduled_job_ids: scheduled_job_ids.clone(),
                                        gateway: gateway.clone(),
                                        coordination_heartbeat_cursor: coordination_heartbeat_cursor.clone(),
                                        terminals: terminals.clone(),
                                        file_watchers: file_watchers.clone(),
                                        lsp_manager: lsp_manager.clone(),
                                        confirm_flags: confirm_flags.clone(),
                                    },
                                )
                                .await
                                {
                                    tracing::warn!("Failed to enter unattended IM mode: {}", e);
                                }
                            }

                            let im_message_mode = {
                                let settings = settings.lock().await;
                                settings.im_message_mode.clone()
                            };

                            let binding = match resolve_or_create_im_binding(&db, &msg).await {
                                Ok(binding) => binding,
                                Err(e) => {
                                    tracing::warn!(
                                        "Failed to resolve IM session binding for channel={} sender={}: {}",
                                        msg.channel,
                                        msg.sender,
                                        e
                                    );
                                    continue;
                                }
                            };
                            let session_id = binding.session_id.clone();
                            {
                                let db_lock = db.lock().await;
                                let _ = db_lock.append_message(&session_id, "user", &msg.content);
                                let _ = db_lock.update_session_status(&session_id, "running");
                            }
                            match app_h.emit("im_session_updated", &session_id) {
                                Ok(()) => info!("Emitted im_session_updated for session={}", session_id),
                                Err(e) => tracing::warn!("Failed to emit im_session_updated: {}", e),
                            }

                            if im_message_mode == "queue" {
                                // -----------------------------------------------------------------
                                // QUEUE MODE: finish the current task, then process next queued msg
                                // -----------------------------------------------------------------
                                let is_cancel_command = {
                                    let c = msg.content.trim();
                                    c == "取消" || c.eq_ignore_ascii_case("cancel")
                                };

                                if is_cancel_command {
                                    let has_active = {
                                        let proc = im_processing.lock().await;
                                        proc.get(&session_id).copied().unwrap_or(false)
                                    };
                                    let has_queued = {
                                        let queues = im_message_queues.lock().await;
                                        queues.get(&session_id).map(|q| !q.is_empty()).unwrap_or(false)
                                    };
                                    if has_active || has_queued {
                                        {
                                            let mut flags = cancel_flags.lock().await;
                                            let flag = flags
                                                .entry(session_id.clone())
                                                .or_insert_with(|| {
                                                    std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false))
                                                });
                                            info!(
                                                "Cancelling current agent for session {} due to cancel command",
                                                session_id
                                            );
                                            flag.store(true, std::sync::atomic::Ordering::Relaxed);
                                        }
                                        let _ = interrupt_codex_background(&app_h, &session_id).await;
                                        {
                                            let mut queues = im_message_queues.lock().await;
                                            queues.remove(&session_id);
                                        }
                                        let cancel_notice = {
                                            let s = settings.lock().await;
                                            if s.language == "zh" {
                                                "已取消当前任务并清空消息队列。".to_string()
                                            } else {
                                                "Current task cancelled and message queue cleared.".to_string()
                                            }
                                        };
                                        let outbound = gateway::OutboundMessage {
                                            channel: msg.channel.clone(),
                                            recipient: msg.reply_target.clone(),
                                            content: cancel_notice,
                                            reply_to: Some(msg.id.clone()),
                                            media: None,
                                            routing_state: msg.routing_state.clone(),
                                        };
                                        let _ = gateway.send(&outbound).await;
                                        continue;
                                    }
                                }

                                let is_processing = {
                                    let proc = im_processing.lock().await;
                                    proc.get(&session_id).copied().unwrap_or(false)
                                };

                                if is_processing {
                                    {
                                        let mut queues = im_message_queues.lock().await;
                                        queues.entry(session_id.clone()).or_default().push(msg.clone());
                                    }
                                    let queue_len = {
                                        let queues = im_message_queues.lock().await;
                                        queues.get(&session_id).map(|q| q.len()).unwrap_or(0)
                                    };
                                    let notice = {
                                        let s = settings.lock().await;
                                        if s.language == "zh" {
                                            format!(
                                                "当前任务处理中，您的新消息已加入队列（前面还有 {} 条）。发送「取消」可终止当前任务并清空队列。",
                                                queue_len
                                            )
                                        } else {
                                            format!(
                                                "Current task is still running. Your new message has been queued ({} ahead). Send 'cancel' to abort.",
                                                queue_len
                                            )
                                        }
                                    };
                                    let outbound = gateway::OutboundMessage {
                                        channel: msg.channel.clone(),
                                        recipient: msg.reply_target.clone(),
                                        content: notice,
                                        reply_to: Some(msg.id.clone()),
                                        media: None,
                                        routing_state: msg.routing_state.clone(),
                                    };
                                    let _ = gateway.send(&outbound).await;
                                    continue;
                                }

                                // Start processing this message
                                {
                                    let mut proc = im_processing.lock().await;
                                    proc.insert(session_id.clone(), true);
                                }

                                let session_lock = {
                                    let mut locks = im_session_locks.lock().await;
                                    locks
                                        .entry(session_id.clone())
                                        .or_insert_with(|| {
                                            std::sync::Arc::new(tokio::sync::Mutex::new(()))
                                        })
                                        .clone()
                                };

                                let state_ref = store::AppState {
                                    db: db.clone(),
                                    settings: settings.clone(),
                                    plan_state: plan_state.clone(),
                                    cancel_flags: cancel_flags.clone(),
                                    confirmation_responses: confirm_resp.clone(),
                                    interactive_responses: interactive_resp.clone(),
                                    app_handle: app_h.clone(),
                                    scheduler: sched.clone(),
                                    scheduled_job_ids: scheduled_job_ids.clone(),
                                    gateway: gateway.clone(),
                                    coordination_heartbeat_cursor: coordination_heartbeat_cursor.clone(),
                                    terminals: terminals.clone(),
                                    file_watchers: file_watchers.clone(),
                                    lsp_manager: lsp_manager.clone(),
                                    confirm_flags: confirm_flags.clone(),
                                };

                                let gw = gateway.clone();
                                let queues_ref = im_message_queues.clone();
                                let processing_ref = im_processing.clone();
                                tokio::spawn(async move {
                                    let _session_guard = session_lock.lock().await;
                                    info!("IM session lock acquired for {}", session_id);

                                    run_im_agent_and_send_reply(&state_ref, &gw, &session_id, &msg).await;

                                    // Drain any queued messages
                                    loop {
                                        let next_msg = {
                                            let mut queues = queues_ref.lock().await;
                                            queues.get_mut(&session_id).and_then(|q| {
                                                if q.is_empty() { None } else { Some(q.remove(0)) }
                                            })
                                        };

                                        if let Some(queued_msg) = next_msg {
                                            info!("Processing queued message for session {}", session_id);
                                            let _ = state_ref.app_handle.emit("im_session_updated", &session_id);
                                            run_im_agent_and_send_reply(&state_ref, &gw, &session_id, &queued_msg).await;
                                        } else {
                                            break;
                                        }
                                    }

                                    {
                                        let mut proc = processing_ref.lock().await;
                                        proc.remove(&session_id);
                                    }
                                });
                            } else {
                                // -----------------------------------------------------------------
                                // CANCEL MODE: cancel previous run and start immediately
                                // -----------------------------------------------------------------
                                let session_lock = {
                                    let mut locks = im_session_locks.lock().await;
                                    locks
                                        .entry(session_id.clone())
                                        .or_insert_with(|| {
                                            std::sync::Arc::new(tokio::sync::Mutex::new(()))
                                        })
                                        .clone()
                                };

                                {
                                    let flags = cancel_flags.lock().await;
                                    if let Some(flag) = flags.get(&session_id) {
                                        info!(
                                            "Cancelling previous agent for session {} due to new inbound message",
                                            session_id
                                        );
                                        flag.store(true, std::sync::atomic::Ordering::Relaxed);
                                    }
                                }
                                let _ = interrupt_codex_background(&app_h, &session_id).await;

                                let state_ref = store::AppState {
                                    db: db.clone(),
                                    settings: settings.clone(),
                                    plan_state: plan_state.clone(),
                                    cancel_flags: cancel_flags.clone(),
                                    confirmation_responses: confirm_resp.clone(),
                                    interactive_responses: interactive_resp.clone(),
                                    app_handle: app_h.clone(),
                                    scheduler: sched.clone(),
                                    scheduled_job_ids: scheduled_job_ids.clone(),
                                    gateway: gateway.clone(),
                                    coordination_heartbeat_cursor: coordination_heartbeat_cursor.clone(),
                                    terminals: terminals.clone(),
                                    file_watchers: file_watchers.clone(),
                                    lsp_manager: lsp_manager.clone(),
                                    confirm_flags: confirm_flags.clone(),
                                };

                                let gw = gateway.clone();
                                tokio::spawn(async move {
                                    let _session_guard = session_lock.lock().await;
                                    info!("IM session lock acquired for {}", session_id);
                                    run_im_agent_and_send_reply(
                                        &state_ref,
                                        &gw,
                                        &session_id,
                                        &msg,
                                    )
                                    .await;
                                });
                            }
                        }
                    }
                });
            }

            {
                let gateway_state = state.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = commands::chat::gateway::sync_gateway_channels(&gateway_state).await {
                        tracing::warn!("Failed to auto-connect configured IM channels: {}", error);
                    }
                });
            }

            let startup_heartbeat_disabled = std::env::var("WORKBUDDY_DISABLE_STARTUP_HEARTBEAT")
                .ok()
                .as_deref()
                == Some("1");

            if !startup_heartbeat_disabled {
                let settings_arc = state.settings.clone();
                let db_arc = state.db.clone();
                let plan_state_arc = state.plan_state.clone();
                let cancel_flags_arc = state.cancel_flags.clone();
                let confirm_resp_arc = state.confirmation_responses.clone();
                let interactive_resp_arc = state.interactive_responses.clone();
                let app_h = app_handle.clone();
                let sched_arc = state.scheduler.clone();
                let scheduled_job_ids_arc = state.scheduled_job_ids.clone();
                let gateway_arc = state.gateway.clone();
                let coordination_heartbeat_cursor_arc = state.coordination_heartbeat_cursor.clone();
                let terminals_arc = state.terminals.clone();
                let file_watchers_arc = state.file_watchers.clone();
                let lsp_manager_arc = state.lsp_manager.clone();
                let confirm_flags_arc = state.confirm_flags.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        let (enabled, interval_mins, prompt) = {
                            let s = settings_arc.lock().await;
                            let raw_prompt = s.heartbeat_prompt.clone();
                            let prompt = if raw_prompt.trim().is_empty() {
                                crate::store::settings::default_heartbeat_prompt()
                            } else {
                                raw_prompt
                            };
                            (s.heartbeat_enabled, s.heartbeat_interval_mins, prompt)
                        };
                        if !enabled || interval_mins == 0 {
                            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                            continue;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(
                            interval_mins as u64 * 60,
                        ))
                        .await;
                        let still_enabled = {
                            let s = settings_arc.lock().await;
                            s.heartbeat_enabled
                        };
                        if !still_enabled {
                            continue;
                        }
                        info!("Heartbeat: triggering agent run");
                        let state_ref = store::AppState {
                            db: db_arc.clone(),
                            settings: settings_arc.clone(),
                            plan_state: plan_state_arc.clone(),
                            cancel_flags: cancel_flags_arc.clone(),
                            confirmation_responses: confirm_resp_arc.clone(),
                            interactive_responses: interactive_resp_arc.clone(),
                            app_handle: app_h.clone(),
                            scheduler: sched_arc.clone(),
                            scheduled_job_ids: scheduled_job_ids_arc.clone(),
                            gateway: gateway_arc.clone(),
                            coordination_heartbeat_cursor: coordination_heartbeat_cursor_arc.clone(),
                            terminals: terminals_arc.clone(),
                            file_watchers: file_watchers_arc.clone(),
                            lsp_manager: lsp_manager_arc.clone(),
                            confirm_flags: confirm_flags_arc.clone(),
                        };
                        let _ = crate::coordination::heartbeat::dispatch_heartbeat(
                            &state_ref,
                            &prompt,
                            "heartbeat",
                        )
                        .await;
                        crate::commands::chat::curator::maybe_run_curator_idle(&state_ref).await;
                    }
                });
            }

            {
                let state_curator = state.clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
                        crate::commands::chat::curator::maybe_run_curator_idle(&state_curator).await;
                    }
                });
            }

            {
                let db_arc = state.db.clone();
                let app_h = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    {
                        let (stale_koi, stale_todo) =
                            crate::pool::bridge::watchdog_recover(db_arc.clone(), 0).await;
                        let stale_sessions = {
                            let db = db_arc.lock().await;
                            db.recover_stale_running_sessions(0).unwrap_or(0)
                        };
                        if stale_koi > 0 || stale_todo > 0 || stale_sessions > 0 {
                            tracing::info!(
                                "Koi patrol startup: recovered {} stale Koi, {} stale todos, {} stale sessions",
                                stale_koi,
                                stale_todo,
                                stale_sessions
                            );
                        }
                        match crate::pool::bridge::activate_pending_todos_arc(
                            &app_h,
                            db_arc.clone(),
                            None,
                        )
                        .await
                        {
                            Ok(activated) if activated > 0 => {
                                tracing::info!(
                                    "Koi patrol startup: activated {} pending todos",
                                    activated
                                );
                            }
                            Err(e) => {
                                tracing::warn!(
                                    "Koi patrol startup: pending todo activation error: {}",
                                    e
                                );
                            }
                            _ => {}
                        }
                    }

                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    loop {
                        let (stale_koi, stale_todo) =
                            crate::pool::bridge::watchdog_recover(db_arc.clone(), 600).await;
                        let stale_sessions = {
                            let db = db_arc.lock().await;
                            db.recover_stale_running_sessions(600).unwrap_or(0)
                        };
                        if stale_koi > 0 || stale_todo > 0 || stale_sessions > 0 {
                            tracing::info!(
                                "Koi patrol: recovered {} stale Koi, {} stale todos, {} stale sessions",
                                stale_koi,
                                stale_todo,
                                stale_sessions
                            );
                        }

                        match crate::pool::bridge::activate_pending_todos_arc(
                            &app_h,
                            db_arc.clone(),
                            None,
                        )
                        .await
                        {
                            Ok(activated) if activated > 0 => {
                                tracing::info!("Koi patrol: activated {} pending todos", activated);
                            }
                            Err(e) => {
                                tracing::warn!(
                                    "Koi patrol: pending todo activation error: {}",
                                    e
                                );
                            }
                            _ => {}
                        }

                        tokio::time::sleep(std::time::Duration::from_secs(120)).await;
                    }
                });
            }

            {
                let db_arc = state.db.clone();
                let app_handle_clone = app_handle.clone();
                tauri::async_runtime::block_on(async {
                    let app_dir = app_handle_clone
                        .path()
                        .app_data_dir()
                        .unwrap_or_else(|_| std::path::PathBuf::from(".xiaoheng"));
                    let skills_dir = app_dir.join("skills");
                    let _ = crate::skills::provenance::ensure_evolution_dirs(&skills_dir);
                    if let Ok(n) =
                        crate::skills::provenance::migrate_flat_skills_to_installed(&skills_dir)
                    {
                        if n > 0 {
                            tracing::info!("Migrated {} flat skills to installed/", n);
                        }
                    }

                    let mut loader = crate::skills::loader::SkillLoader::new(&skills_dir);
                    if let Err(e) = loader.load_all() {
                        tracing::warn!(
                            "Startup skill sync: failed to load skills from disk: {}",
                            e
                        );
                    }

                    let db = db_arc.lock().await;
                    for skill in loader.list_skills() {
                        if skill.name.is_empty() || skill.name == "unnamed" {
                            continue;
                        }
                        let safe_id: String = skill
                            .name
                            .chars()
                            .map(|c| {
                                if c.is_alphanumeric() || c == '-' || c == '_' {
                                    c
                                } else {
                                    '_'
                                }
                            })
                            .collect::<String>()
                            .to_lowercase();
                        if let Err(e) =
                            db.upsert_skill(&safe_id, &skill.name, &skill.description, "📦")
                        {
                            tracing::warn!(
                                "Startup skill sync: failed to upsert '{}': {}",
                                skill.name,
                                e
                            );
                        } else {
                            tracing::debug!("Startup skill sync: upserted '{}'", skill.name);
                        }
                    }

                    if let Ok(db_skills) = db.list_skills() {
                        for s in db_skills {
                            if s.name == "unnamed" || s.id == "unnamed" {
                                let _ = db.delete_skill(&s.id);
                                tracing::info!(
                                    "Startup skill sync: removed stale 'unnamed' entry '{}'",
                                    s.id
                                );
                            }
                        }
                    }
                });
            }

            {
                let db_arc = state.db.clone();
                tauri::async_runtime::block_on(async {
                    let db = db_arc.lock().await;
                    match db.dedup_kois() {
                        Ok(0) => {}
                        Ok(n) => info!("Startup dedup: removed {} duplicate Koi entries", n),
                        Err(e) => tracing::warn!("Startup dedup failed: {}", e),
                    }
                });
            }

            {
                let db_arc = state.db.clone();
                let settings_arc = state.settings.clone();
                tauri::async_runtime::block_on(async {
                    let should_seed = {
                        let settings = settings_arc.lock().await;
                        !settings.starter_kois_initialized
                    };

                    if should_seed {
                        let created = {
                            let db = db_arc.lock().await;
                            db.ensure_starter_kois()
                        };

                        match created {
                            Ok(created) => {
                                let mut settings = settings_arc.lock().await;
                                settings.starter_kois_initialized = true;
                                if let Err(e) = settings.save() {
                                    tracing::warn!(
                                        "Startup Koi seed: failed to persist init flag: {}",
                                        e
                                    );
                                }

                                if created.is_empty() {
                                    info!(
                                        "Startup Koi seed: skipped starter Koi creation because Koi already exist"
                                    );
                                } else {
                                    let names = created
                                        .iter()
                                        .map(|k| k.name.clone())
                                        .collect::<Vec<_>>()
                                        .join(", ");
                                    info!("Startup Koi seed: created starter Koi [{}]", names);
                                }
                            }
                            Err(e) => tracing::warn!("Startup Koi seed failed: {}", e),
                        }
                    }
                });
            }

            {
                let db_arc = state.db.clone();
                tauri::async_runtime::block_on(async {
                    let db = db_arc.lock().await;
                    let _ = db.recover_stale_koi_status();
                    let _ = db.recover_stale_todos();
                    let _ = db.recover_stale_running_sessions(0);
                });
            }

            {
                if let Some(tray) = app.tray_by_id("main") {
                    use tauri::menu::{Menu, MenuItem};
                    if let (Ok(show_i), Ok(quit_i)) = (
                        MenuItem::with_id(&app_handle, "tray_show", "显示主界面", true, None::<&str>),
                        MenuItem::with_id(
                            &app_handle,
                            "tray_quit",
                            "退出 Harmony Work",
                            true,
                            None::<&str>,
                        ),
                    ) {
                        if let Ok(menu) = Menu::with_items(&app_handle, &[&show_i, &quit_i]) {
                            if let Err(e) = tray.set_menu(Some(menu)) {
                                tracing::warn!("Tray set_menu: {}", e);
                            }
                        }
                    }
                    let _ = tray.set_tooltip(Some("Harmony Work"));
                }
            }

            info!("Harmony Work started");

            #[cfg(debug_assertions)]
            {
                if std::env::var("WORKBUDDY_HIDE_WINDOWS_ON_STARTUP")
                    .ok()
                    .as_deref()
                    == Some("1")
                    || std::env::var("WORKBUDDY_RUN_COLLAB_TRIAL")
                        .ok()
                        .as_deref()
                        == Some("1")
                {
                    if let Some(main) = super::main_window::get(&app_handle) {
                        let _ = main.hide();
                    }
                }

                let mut startup_headless_state = state.clone();
                startup_headless_state.app_handle = app_handle.clone();
                let mut startup_trial_state = state.clone();
                startup_trial_state.app_handle = app_handle.clone();

                if let Some(prompt) = runtime_env("WORKBUDDY_HEADLESS_PROMPT") {
                    if !prompt.trim().is_empty() {
                        let state_ref = startup_headless_state;
                        let app_for_headless = app_handle.clone();
                        let exit_after = runtime_env("WORKBUDDY_EXIT_AFTER_HEADLESS_PROMPT")
                        .as_deref()
                            == Some("1");
                        let session_id = runtime_env("WORKBUDDY_HEADLESS_SESSION_ID")
                            .unwrap_or_else(|| "startup_headless".to_string());
                        let session_title = runtime_env("WORKBUDDY_HEADLESS_SESSION_TITLE")
                            .unwrap_or_else(|| "Startup Headless Task".to_string());
                        let channel = runtime_env("WORKBUDDY_HEADLESS_CHANNEL")
                            .unwrap_or_else(|| "startup".to_string());
                        let extra_system_context =
                            runtime_env("WORKBUDDY_HEADLESS_EXTRA_SYSTEM_CONTEXT");
                        tauri::async_runtime::spawn(async move {
                            tracing::info!(
                                "Startup hook: running headless Codex task session_id={}",
                                session_id
                            );
                            match run_codex_background(
                                &state_ref,
                                &session_id,
                                &prompt,
                                None,
                                &channel,
                                CodexBackgroundOptions {
                                    extra_context: extra_system_context,
                                    session_title: Some(session_title),
                                    session_source: Some("startup_hook".to_string()),
                                    ..CodexBackgroundOptions::default()
                                },
                            )
                            .await
                            {
                                Ok(output) => tracing::info!(
                                    "Startup hook: headless Codex task completed, chars={}, preview={}",
                                    output.final_message.chars().count(),
                                    output.final_message.chars().take(400).collect::<String>()
                                ),
                                Err(e) => {
                                    tracing::error!("Startup hook: headless Codex task failed: {}", e)
                                }
                            }
                            if exit_after {
                                tracing::info!("Startup hook: exiting after headless Codex task");
                                app_for_headless.exit(0);
                            }
                        });
                    }
                }

                if std::env::var("WORKBUDDY_RUN_COLLAB_TRIAL")
                    .ok()
                    .as_deref()
                    == Some("1")
                {
                    let state_ref = startup_trial_state;
                    let app_for_trial = app_handle.clone();
                    let exit_after_trial =
                        std::env::var("WORKBUDDY_EXIT_AFTER_COLLAB_TRIAL")
                            .ok()
                            .as_deref()
                            == Some("1");
                    tauri::async_runtime::spawn(async move {
                        tracing::info!("Startup hook: running real collaboration trial");
                        match crate::commands::chat::collab_trial::run_collaboration_trial_with_state(
                            app_for_trial.clone(),
                            &state_ref,
                        )
                        .await
                        {
                            Ok(status) => {
                                tracing::info!(
                                    "Startup hook: collaboration trial completed, completed={}, pool_id={}, steps={}",
                                    status.completed,
                                    status.pool_id,
                                    status.steps.len()
                                );
                            }
                            Err(e) => {
                                tracing::error!("Startup hook: collaboration trial failed: {}", e)
                            }
                        }
                        if exit_after_trial {
                            tracing::info!("Startup hook: exiting after collaboration trial");
                            app_for_trial.exit(0);
                        }
                    });
                }
            }

            crate::updater::setup(app.handle());
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => {
                if let Some(main) = super::main_window::get(app) {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
                if let Some(overlay) = app.get_webview_window("overlay") {
                    let _ = overlay.hide();
                }
            }
            "tray_quit" => {
                crate::app::shutdown::request_app_exit(app.clone());
            }
            _ => {}
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            crate::updater::update_status,
            crate::updater::update_check,
            crate::updater::update_install,
            crate::updater::update_cancel,
            crate::updater::update_set_channel,
            crate::mac_update_panel::show_macos_update,
            crate::mac_update_panel::close_macos_update,
            crate::mac_mobile_bridge::show_macos_mobile_bridge,
            crate::mac_mobile_bridge::update_macos_mobile_bridge,
            crate::mac_mobile_bridge::close_macos_mobile_bridge,
            open_path,
            crate::windows_native_shell::set_windows_shell_state,
            crate::mac_native_shell::set_macos_shell_state,
            crate::mac_native_shell::show_macos_dropdown,
            crate::mac_native_shell::close_macos_dropdown,
            crate::mac_native_shell::update_macos_dropdown,
            crate::mac_native_shell::show_macos_menu,
            crate::mac_native_shell::show_macos_annotation,
            crate::mac_native_shell::close_macos_annotation,
            crate::mac_native_shell::show_macos_info,
            crate::mac_native_shell::close_macos_info,
            crate::mac_native_shell::show_macos_dialog,
            crate::mac_native_shell::close_macos_dialog,
            crate::codex_runtime::service::codex_runtime_diagnostic,
            crate::codex_runtime::service::codex_chat_send,
            crate::codex_runtime::service::codex_chat_cancel,
            commands::artifact_preview::get_artifact_preview,
            commands::artifact_preview::save_artifact_copy,
            commands::artifact_preview::artifact_file_action,
            commands::usage_policy::usage_get,
            commands::workbench_browser::open_workbench_browser,
            commands::workbench_browser::sync_workbench_browser,
            commands::workbench_browser::control_workbench_browser,
            commands::global_search::global_search,
            commands::usage_policy::usage_set_budget,
            // config/
            commands::config::settings::get_settings,
            commands::config::settings::get_default_workspace,
            commands::config::settings::save_settings,
            commands::config::settings::fetch_provider_models,
            commands::config::settings::is_configured,
            commands::config::memory::list_memories,
            commands::config::memory::list_memories_for_koi,
            commands::config::memory::add_memory,
            commands::config::memory::delete_memory,
            commands::config::memory::clear_memories,
            commands::config::skills::list_skills,
            commands::config::skills::toggle_skill,
            commands::config::skills::scan_skill_catalog,
            commands::config::skills::sync_skills_from_disk,
            commands::config::skills::verify_skill_runtime,
            commands::config::skills::install_skill,
            commands::config::skills::uninstall_skill,
            commands::config::skills::clawhub_search,
            commands::config::skills::clawhub_install,
            commands::config::skills::harmony_market_search,
            commands::config::skills::harmony_market_install,
            commands::config::claude_plugins::claude_plugins_list,
            commands::config::claude_plugins::claude_plugins_detail,
            commands::config::claude_plugins::claude_plugins_install,
            commands::config::openai_skills::openai_skills_list,
            commands::config::openai_skills::openai_skills_detail,
            commands::config::openai_skills::openai_skills_install,
            commands::config::skills::check_skill_compat,
            commands::config::activity::get_session_activity_log,
            commands::config::skill_evolution::promote_skill,
            commands::config::skill_evolution::discard_draft_skill,
            commands::config::skill_evolution::lock_skill,
            commands::config::skill_evolution::unlock_skill,
            commands::config::skill_evolution::pin_skill,
            commands::config::skill_evolution::unpin_skill,
            commands::config::skill_evolution::list_skill_revisions,
            commands::config::skill_evolution::list_skill_usage,
            commands::config::skill_evolution::curator_status,
            commands::config::skill_evolution::curator_run,
            commands::config::skill_evolution::curator_rollback,
            commands::config::skill_evolution::restore_archived_skill,
            commands::config::audit::get_audit_log,
            commands::config::audit::clear_audit_log,
            commands::config::user_tools::list_user_tools,
            commands::config::user_tools::install_user_tool,
            commands::config::user_tools::uninstall_user_tool,
            commands::config::user_tools::save_user_tool_config,
            commands::config::user_tools::get_user_tool_config,
            commands::config::tools::list_builtin_tools,
            commands::config::tools::trigger_heartbeat,
            commands::config::mcp::list_mcp_servers,
            commands::config::mcp::save_mcp_servers,
            commands::config::mcp::test_mcp_server,
            commands::config::enterprise_capability::list_enterprise_capability_templates,
            commands::config::enterprise_capability::get_enterprise_capability_status,
            commands::config::enterprise_capability::enable_enterprise_capability,
            commands::config::enterprise_capability::test_enterprise_capability,
            commands::config::primary_channels::initialize_primary_channel,
            // marketing portal/
            commands::account_settings_sync::account_settings_sync_status,
            commands::account_settings_sync::account_settings_sync_prepare,
            commands::account_settings_sync::account_settings_sync_catalog,
            commands::account_settings_sync::account_settings_sync_preview,
            commands::account_settings_sync::account_settings_sync_backup,
            commands::account_settings_sync::account_settings_sync_backup_selected,
            commands::account_settings_sync::account_settings_sync_restore,
            commands::account_settings_sync::account_settings_sync_restore_selected,
            commands::account_settings_sync::account_settings_sync_delete,
            commands::mobile_bridge::mobile_bridge_start_pairing,
            commands::mobile_bridge::mobile_bridge_set_device,
            commands::mobile_bridge::mobile_bridge_sign_out,
            commands::mobile_bridge::mobile_bridge_pairing_status,
            commands::mobile_bridge::mobile_bridge_sync,
            commands::mobile_bridge::mobile_bridge_active_turn,
            commands::mobile_bridge::mobile_bridge_task_events,
            commands::mobile_bridge::mobile_bridge_attachments,
            commands::mobile_attachment::mobile_attachment_open,
            commands::mobile_attachment::mobile_attachment_authorize,
            commands::mobile_attachment::mobile_attachment_read_chunk,
            commands::mobile_attachment::mobile_attachment_cancel,
            commands::mobile_bridge::mobile_bridge_changes,
            commands::mobile_bridge::mobile_bridge_tasks,
            commands::mobile_bridge::mobile_bridge_devices,
            commands::mobile_bridge::mobile_bridge_unlink,
            commands::mobile_bridge::mobile_bridge_signals,
            commands::mobile_bridge::mobile_bridge_send_signal,
            commands::mobile_bridge::mobile_bridge_start_worker,
            commands::mobile_bridge::mobile_bridge_stop_worker,
            commands::marketing::marketing_login,
            commands::marketing::marketing_logout,
            commands::marketing::marketing_me,
            commands::watch_library::watch_library_request,
            commands::watch_library::watch_library_media,
            commands::watch_library::watch_library_image_query,
            commands::watch_library::uploads::watch_library_uploads,
            commands::watch_library::uploads::watch_library_upload_start,
            commands::watch_library::uploads::marketing_resumable_upload_start,
            commands::watch_library::uploads::watch_library_upload_action,
            commands::watch_library::watch_library_prepare_asset,
            commands::marketing::marketing_account_overview,
            commands::marketing::marketing_asset_summary,
            commands::marketing::marketing_asset_folders,
            commands::marketing::marketing_asset_formats,
            commands::marketing::marketing_assets,
            commands::marketing::marketing_upload_assets,
            commands::marketing::marketing_campaign_summary,
            commands::marketing::marketing_douyin_accounts,
            commands::marketing::marketing_asset_data_url,
            commands::marketing::marketing_save_asset,
            commands::marketing::marketing_prepare_asset_for_chat,
            commands::marketing::marketing_creative_jobs,
            commands::marketing::marketing_creative_job,
            commands::marketing::marketing_creative_music_config,
            commands::marketing::marketing_creative_create_music,
            commands::marketing::marketing_creative_compose_music_prompt,
            commands::marketing::marketing_creative_create_image,
            commands::marketing::marketing_creative_stage_for_chat,
            commands::marketing::marketing_creative_adopt_music_artifact,
            commands::marketing::marketing_creative_music_feedback,
            commands::marketing::marketing_creative_admin_upsert_music_brand,
            commands::marketing::marketing_creative_admin_upsert_music_business_line,
            commands::marketing::marketing_creative_save_to_workspace,
            commands::marketing::marketing_creative_upload_reference,
            // harvis generation/
            commands::harvis_generate::harvis_generate,
            commands::harvis_generate::harvis_query_task,
            commands::harvis_generate::harvis_query_task_content,
            commands::harvis_generate::harvis_save_result,
            commands::harvis_generate::harvis_preview_result,
            // harmony cut/
            commands::harmony_cut::harmony_cut_health,
            commands::harmony_cut::harmony_cut_start_service,
            commands::harmony_cut::harmony_cut_prepare,
            commands::harmony_cut::harmony_cut_continue,
            commands::harmony_cut::harmony_cut_projects,
            commands::harmony_cut::harmony_cut_project,
            // chat/
            commands::chat::create_session,
            commands::chat::list_sessions,
            commands::chat::delete_session,
            commands::chat::rename_session,
            commands::chat::set_session_workspace,
            commands::chat::get_messages,
            commands::chat::get_turn_execution_history,
            commands::chat::list_session_artifacts,
            commands::chat::chat_cancel,
            commands::journal::journal_list_changes,
            commands::journal::journal_undo_last,
            commands::journal::journal_review,
            commands::journal::journal_diff,
            commands::journal::journal_restore_file,
            commands::chat::get_context_preview,
            commands::chat::scheduler::list_tasks,
            commands::chat::scheduler::create_task,
            commands::chat::scheduler::update_task,
            commands::chat::scheduler::delete_task,
            commands::chat::scheduler::ensure_memory_consolidation_task,
            commands::chat::scheduler::run_memory_consolidation_now,
            commands::chat::scheduler::trigger_memory_consolidation_for_session,
            commands::chat::scheduler::run_task_now,
            commands::chat::scheduler::trigger_task_by_event,
            commands::chat::gateway::list_gateway_channels,
            commands::chat::gateway::diagnose_gateway_channels,
            commands::chat::gateway::connect_gateway_channels,
            commands::chat::gateway::disconnect_gateway_channels,
            commands::chat::gateway::start_wechat_login,
            commands::chat::gateway::poll_wechat_login,
            commands::chat::debug::list_debug_scenarios,
            commands::chat::debug::run_debug_scenario,
            commands::chat::debug::run_all_debug_scenarios,
            commands::chat::debug::get_debug_report,
            commands::chat::debug::get_log_tail,
            commands::chat::fish::get_fish_dir,
            commands::chat::fish::list_fish,
            commands::chat::collab_trial::run_collaboration_trial,
            // pool/
            commands::pool::list_pool_sessions,
            commands::pool::create_pool_session,
            commands::pool::delete_pool_session,
            commands::pool::get_pool_messages,
            commands::pool::send_pool_message,
            commands::pool::get_pool_org_spec,
            commands::pool::update_pool_org_spec,
            commands::pool::update_pool_session_config,
            commands::pool::update_pool_session_dir,
            commands::pool::list_pool_members,
            commands::pool::add_pool_member,
            commands::pool::remove_pool_member,
            commands::pool::dispatch_koi_task,
            commands::pool::cancel_koi_task,
            commands::pool::handle_pool_mention,
            commands::pool::pause_pool_session,
            commands::pool::resume_pool_session,
            commands::pool::archive_pool_session,
            commands::pool::koi::list_kois,
            commands::pool::koi::get_koi,
            commands::pool::koi::create_koi,
            commands::pool::koi::update_koi,
            commands::pool::koi::delete_koi,
            commands::pool::koi::get_koi_delete_info,
            commands::pool::koi::set_koi_active,
            commands::pool::koi::get_koi_palette,
            commands::pool::koi::dedup_kois,
            commands::pool::board::list_koi_todos,
            commands::pool::board::create_koi_todo,
            commands::pool::board::update_koi_todo,
            commands::pool::board::claim_koi_todo,
            commands::pool::board::complete_koi_todo,
            commands::pool::board::resume_koi_todo,
            commands::pool::board::delete_koi_todo,
            // ide/
            commands::ide::ide_list_files,
            commands::ide::ide_read_file,
            commands::ide::ide_write_file,
            commands::ide::ide_file_action,
            commands::ide::ide_search_files,
            commands::ide::ide_git_status,
            commands::ide::ide_git_diff,
            commands::ide::ide_git_branches,
            commands::ide::ide_git_file_at_ref,
            commands::ide::ide_git_add,
            commands::ide::ide_git_reset,
            commands::ide::ide_git_add_all,
            commands::ide::ide_git_reset_all,
            commands::ide::ide_git_commit,
            commands::ide::ide_git_checkout,
            commands::ide::ide_git_create_branch,
            commands::ide::ide_terminal_create,
            commands::ide::ide_terminal_write,
            commands::ide::ide_terminal_resize,
            commands::ide::ide_terminal_destroy,
            commands::ide::ide_start_watcher,
            commands::ide::ide_stop_watcher,
            commands::ide::ide_lsp_list_languages,
            commands::ide::ide_lsp_start,
            commands::ide::ide_lsp_stop,
            // platform/
            commands::platform::system::get_vm_status,
            commands::platform::system::get_runtime_capabilities,
            commands::platform::system::check_runtimes,
            commands::platform::system::check_environment_bootstrap,
            commands::platform::system::run_environment_bootstrap,
            commands::platform::system::runtime_health::check_runtime_diagnostics,
            commands::platform::system::runtime_health::export_runtime_diagnostics,
            commands::platform::system::install_environment_bootstrap_item,
            commands::platform::system::check_system_dependencies,
            commands::platform::system::check_privilege_elevation,
            commands::platform::system::run_system_dependency_action,
            commands::platform::system::set_runtime_path,
            commands::platform::permission::respond_permission,
            commands::platform::interactive::respond_interactive_ui,
            commands::platform::window::enter_minimal_mode,
            commands::platform::window::exit_minimal_mode,
            commands::platform::window::quit_app,
            commands::platform::window::restart_app,
            commands::platform::window::set_overlay_position,
            commands::platform::window::save_overlay_position,
            commands::platform::window::set_app_theme,
            commands::platform::window::set_window_theme_border,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Harmony Work Desktop");
}

#[cfg(test)]
mod tests {
    use super::{
        resolve_im_outbound_route, resolve_or_create_im_binding, should_register_single_instance,
    };
    use crate::{gateway, store};
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn security_open_path_rejects_unknown_protocol_before_launch() {
        assert!(super::open_path("harmony-security-test-unknown://sentinel".into()).is_err());
    }

    #[test]
    fn security_open_path_never_uses_command_interpreter() {
        let source = include_str!("bootstrap.rs");
        let implementation = source
            .split("pub(crate) fn open_path")
            .nth(1)
            .unwrap()
            .split("#[cfg_attr(mobile")
            .next()
            .unwrap();
        assert!(!implementation.contains("std_command(\"cmd\")"));
    }

    fn inbound_message() -> gateway::InboundMessage {
        gateway::InboundMessage {
            id: "msg-1".to_string(),
            channel: "wechat".to_string(),
            sender: "wx-user-1".to_string(),
            sender_name: Some("Alice".to_string()),
            content: "hello".to_string(),
            reply_target: "wx-user-1|ctx-1".to_string(),
            conversation_key: Some("dm:wx-user-1".to_string()),
            is_group: false,
            group_name: None,
            timestamp: 1,
            media: None,
            routing_state: Some(json!({
                "context_token": "ctx-1",
                "session_id": "",
                "from_user_id": "wx-user-1",
            })),
        }
    }

    #[test]
    fn debug_builds_do_not_claim_the_release_single_instance_lock() {
        assert!(!should_register_single_instance(false, true));
        assert!(!should_register_single_instance(true, true));
        assert!(!should_register_single_instance(true, false));
        assert!(should_register_single_instance(false, false));
    }

    #[tokio::test]
    async fn resolve_or_create_im_binding_reuses_existing_session_and_updates_route() {
        let db = Arc::new(tokio::sync::Mutex::new(
            store::Database::open_in_memory().expect("in-memory db"),
        ));

        let first = resolve_or_create_im_binding(&db, &inbound_message())
            .await
            .expect("first binding");

        let mut followup = inbound_message();
        followup.id = "msg-2".to_string();
        followup.reply_target = "wx-user-1|ctx-2".to_string();
        followup.routing_state = Some(json!({
            "context_token": "ctx-2",
            "session_id": "",
            "from_user_id": "wx-user-1",
        }));

        let second = resolve_or_create_im_binding(&db, &followup)
            .await
            .expect("second binding");

        assert_eq!(second.session_id, first.session_id);
        assert_eq!(second.latest_reply_target, "wx-user-1|ctx-2");
        assert_eq!(
            second
                .routing_state_json
                .as_deref()
                .expect("routing_state_json"),
            r#"{"context_token":"ctx-2","from_user_id":"wx-user-1","session_id":""}"#
        );
    }

    #[tokio::test]
    async fn resolve_im_outbound_route_prefers_persisted_binding_state() {
        let db = Arc::new(tokio::sync::Mutex::new(
            store::Database::open_in_memory().expect("in-memory db"),
        ));
        let msg = inbound_message();
        let binding = resolve_or_create_im_binding(&db, &msg)
            .await
            .expect("binding");

        let (recipient, routing_state) = resolve_im_outbound_route(
            &db,
            &binding.session_id,
            &binding.channel,
            "fallback-user",
            Some(json!({ "context_token": "fallback" })),
        )
        .await;

        assert_eq!(recipient, "wx-user-1|ctx-1");
        assert_eq!(
            routing_state.expect("routing state")["context_token"],
            "ctx-1"
        );
    }
}
