//! Desktop-owned Windows Harvis queue. Models, workers and task records are
//! keyed to the signed-in Harmony account, never the selected chat provider.
use super::config::settings::{extract_models, ProviderModelInfo};
use super::marketing::{
    active_harvis_account, active_harvis_credentials, cookie_snapshot, ensure_current_session,
};
use crate::harvis_responses::{generation_body, reported_progress, task_progress_id, task_result};
use crate::service_urls::HARMONY_API_BASE;
use crate::store::{AppState, Database};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Emitter, State};

const KINDS: [&str; 3] = ["image", "music", "video"];
const CHANGE: &str = "windows-harvis-jobs-changed";
const UNKNOWN: &str = "暂未确认网关是否已接单。为避免重复计费，没有自动重发。";

#[derive(Clone)]
struct Credential {
    generation: u64,
    owner: String,
    key: String,
}

impl Credential {
    async fn load() -> Result<Self, String> {
        let (generation, owner, key) = active_harvis_credentials().await?;
        Ok(Self {
            generation,
            owner,
            key,
        })
    }

    fn check(&self) -> Result<(), String> {
        ensure_current_session(self.generation)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    task_id: String,
    owner_id: String,
    session_id: Option<String>,
    tool_id: Option<String>,
    workspace: Option<PathBuf>,
    #[serde(default)]
    require_save_approval: bool,
    #[serde(default)]
    save_authorized: bool,
    kind: String,
    prompt: String,
    model: String,
    phase: String,
    progress: Option<u8>,
    upstream_id: Option<String>,
    result_url: Option<String>,
    local_path: Option<PathBuf>,
    error_message: Option<String>,
    query_error: Option<String>,
    adopted: Option<bool>,
    rating: Option<u8>,
    request: Value,
    created_at: i64,
}

impl Job {
    fn view(&self) -> Value {
        let status = match self.phase.as_str() {
            "queued" | "submitting" => "pending",
            "completed" | "awaiting_save" => "succeeded",
            "failed" | "unknown" => "failed",
            _ => "processing",
        };
        json!({
            "taskId": self.task_id, "sessionId": self.session_id, "ownerId": self.owner_id,
            "canSaveToWorkspace": self.workspace.is_some(),
            "kind": self.kind, "model": self.model, "prompt": self.prompt, "createdAt": self.created_at,
            "status": status, "phase": self.phase, "progress": self.progress,
            "resultUrl": self.result_url, "localPath": self.local_path,
            "adopted": self.adopted, "rating": self.rating,
            "errorMessage": self.error_message, "queryError": self.query_error
        })
    }
}

fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn init(db: &Database) -> Result<(), String> {
    db.conn
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS windows_harvis_models (
            owner TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(owner,kind)
        );
        CREATE TABLE IF NOT EXISTS windows_harvis_jobs (
            id TEXT PRIMARY KEY, owner TEXT NOT NULL, session TEXT, tool TEXT,
            phase TEXT NOT NULL, updated INTEGER NOT NULL, data TEXT NOT NULL,
            UNIQUE(session,tool)
        );
        CREATE INDEX IF NOT EXISTS windows_harvis_pending
            ON windows_harvis_jobs(owner,phase,updated);",
        )
        .map_err(error)
}

fn write(db: &Database, job: &Job, create: bool) -> Result<bool, String> {
    let data = serde_json::to_string(job).map_err(error)?;
    if create {
        db.conn.execute(
            "INSERT OR IGNORE INTO windows_harvis_jobs(id,owner,session,tool,phase,updated,data)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![job.task_id,job.owner_id,job.session_id,job.tool_id,job.phase,now(),data],
        ).map(|n| n == 1).map_err(error)
    } else {
        db.conn.execute(
            "UPDATE windows_harvis_jobs SET phase=?2,updated=?3,data=?4 WHERE id=?1 AND owner=?5",
            params![job.task_id,job.phase,now(),data,job.owner_id],
        ).map(|n| n == 1).map_err(error)
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn load_jobs(
    db: &Database,
    filter: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> Result<Vec<Job>, String> {
    let mut stmt = db
        .conn
        .prepare(&format!("SELECT data FROM windows_harvis_jobs {filter}"))
        .map_err(error)?;
    let rows = stmt
        .query_map(bind, |row| row.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|row| serde_json::from_str(&row.map_err(error)?).map_err(error))
        .collect()
}

fn selected_model(db: &Database, owner: &str, kind: &str) -> Result<Option<String>, String> {
    db.conn
        .query_row(
            "SELECT model FROM windows_harvis_models WHERE owner=?1 AND kind=?2",
            [owner, kind],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)
}

fn default_model<'a>(models: &'a [ProviderModelInfo], kind: &str) -> Option<&'a str> {
    let preferred = match kind {
        "image" => "gpt-image-2",
        "music" => "suno_music",
        _ => "",
    };
    let mut eligible = models.iter().filter(|model| model.kind == kind);
    if let Some(model) = eligible.clone().find(|model| model.id == preferred) {
        return Some(model.id.as_str());
    }
    let first = eligible.next()?;
    eligible.next().is_none().then_some(first.id.as_str())
}

fn valid_model(models: &[ProviderModelInfo], kind: &str, id: &str) -> bool {
    models
        .iter()
        .any(|model| model.kind == kind && model.id == id)
}

fn client(secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(secs))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(error)
}

async fn catalog(credential: &Credential) -> Result<Vec<ProviderModelInfo>, String> {
    credential.check()?;
    let response = client(18)?
        .get(format!("{HARMONY_API_BASE}/models"))
        .bearer_auth(&credential.key)
        .send()
        .await
        .map_err(|_| "暂时无法获取 Harmony 创作模型，请检查网络后重试。".to_string())?;
    credential.check()?;
    if !response.status().is_success() {
        return Err(gateway_error(response.status()));
    }
    let body = response
        .json::<Value>()
        .await
        .map_err(|_| "Harmony 模型列表格式异常。".to_string())?;
    credential.check()?;
    Ok(extract_models(&body)
        .into_iter()
        .filter(|model| KINDS.contains(&model.kind.as_str()))
        .collect())
}

fn gateway_error(status: reqwest::StatusCode) -> String {
    match status.as_u16() {
        401 | 403 => "个人 Harmony API Key 不可用或没有该模型权限，请刷新账号凭据。".into(),
        402 => "Harmony 账号额度不足，请在个人账户中查看。".into(),
        429 => "Harmony 请求过多，请稍后再试。".into(),
        n => format!("Harmony 创作请求失败（HTTP {n}）。"),
    }
}

#[tauri::command]
pub async fn harvis_account_options(state: State<'_, AppState>) -> Result<Value, String> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("此设置目前仅适用于桌面端（Windows / macOS）。".into());
    }
    let credential = Credential::load().await?;
    let models = catalog(&credential).await?;
    let db = state.db.lock().await;
    credential.check()?;
    init(&db)?;
    let mut selections = serde_json::Map::new();
    for kind in KINDS {
        let model = selected_model(&db, &credential.owner, kind)?
            .or_else(|| default_model(&models, kind).map(str::to_string));
        selections.insert(kind.to_string(), json!(model.unwrap_or_default()));
    }
    Ok(json!({ "userId": credential.owner, "models": models, "selections": selections }))
}

#[tauri::command]
pub async fn harvis_set_model(
    state: State<'_, AppState>,
    kind: String,
    model: String,
) -> Result<(), String> {
    if !cfg!(any(windows, target_os = "macos")) || !KINDS.contains(&kind.as_str()) {
        return Err("不支持该创作类型。".into());
    }
    let credential = Credential::load().await?;
    let model = model.trim();
    if !model.is_empty() && !valid_model(&catalog(&credential).await?, &kind, model) {
        return Err("当前账号无法使用该类型的指定模型。".into());
    }
    let db = state.db.lock().await;
    credential.check()?;
    init(&db)?;
    if model.is_empty() {
        db.conn
            .execute(
                "DELETE FROM windows_harvis_models WHERE owner=?1 AND kind=?2",
                [&credential.owner, &kind],
            )
            .map_err(error)?;
    } else {
        db.conn
            .execute(
                "INSERT INTO windows_harvis_models(owner,kind,model) VALUES(?1,?2,?3)
             ON CONFLICT(owner,kind) DO UPDATE SET model=excluded.model",
                params![credential.owner, kind, model],
            )
            .map_err(error)?;
    }
    let _ = state.app_handle.emit("windows-harvis-settings-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn windows_harvis_jobs(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<Value, String> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("此任务队列目前仅适用于桌面端（Windows / macOS）。".into());
    }
    let (generation, owner) = active_harvis_account().await?;
    let db = state.db.lock().await;
    ensure_current_session(generation)?;
    init(&db)?;
    let jobs = load_jobs(
        &db,
        "WHERE owner=?1 AND (?2 IS NULL OR session=?2) ORDER BY rowid DESC LIMIT 200",
        &[&owner, &session_id],
    )?;
    Ok(json!(jobs.iter().map(Job::view).collect::<Vec<_>>()))
}

#[tauri::command]
pub async fn windows_harvis_feedback(
    state: State<'_, AppState>,
    task_id: String,
    adopted: Option<bool>,
    rating: Option<u8>,
) -> Result<(), String> {
    if !cfg!(any(windows, target_os = "macos")) || rating.is_some_and(|n| !(1..=5).contains(&n)) {
        return Err("作品评分无效。".into());
    }
    let (generation, owner) = active_harvis_account().await?;
    let db = state.db.lock().await;
    ensure_current_session(generation)?;
    init(&db)?;
    let mut jobs = load_jobs(
        &db,
        "WHERE id=?1 AND owner=?2 AND phase IN ('completed','awaiting_save')",
        &[&task_id, &owner],
    )?;
    let job = jobs.first_mut().ok_or("未找到可评价的创作成果。")?;
    if let Some(value) = adopted {
        job.adopted = Some(value);
    }
    if let Some(value) = rating {
        job.rating = Some(value);
    }
    write(&db, job, false)?;
    let _ = state.app_handle.emit(CHANGE, ());
    Ok(())
}

#[tauri::command]
pub async fn windows_harvis_save_to_workspace(
    state: State<'_, AppState>,
    session_id: String,
    task_id: String,
) -> Result<(), String> {
    if !cfg!(any(windows, target_os = "macos")) {
        return Err("此操作目前仅适用于桌面端（Windows / macOS）。".into());
    }
    let (generation, owner) = active_harvis_account().await?;
    let db = state.db.lock().await;
    ensure_current_session(generation)?;
    init(&db)?;
    let mut jobs = load_jobs(
        &db,
        "WHERE id=?1 AND owner=?2 AND session=?3 AND phase IN ('awaiting_save','completed')",
        &[&task_id, &owner, &session_id],
    )?;
    let job = jobs.first_mut().ok_or("未找到该会话的成品。")?;
    if job.local_path.is_some() || job.workspace.is_none() || job.result_url.is_none() {
        return Err("此成品无需保存，或工作区不可写。".into());
    }
    job.save_authorized = true;
    job.query_error = None;
    job.phase = "saving".into();
    write(&db, job, false)?;
    let _ = state.app_handle.emit(CHANGE, ());
    Ok(())
}

pub async fn enqueue_page(state: &AppState, request: Value) -> Result<Value, String> {
    let kind = request
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let id = uuid::Uuid::new_v4().to_string();
    let (generation, _) = cookie_snapshot().await;
    let mut view = enqueue(
        state,
        id.clone(),
        &kind,
        request,
        None,
        None,
        None,
        false,
        generation,
    )
    .await?;
    view["task_id"] = json!(id);
    view["managed_by_desktop"] = json!(true);
    Ok(view)
}

fn turn_request(raw: &str, expected_tool: &str) -> Option<(String, String, Value)> {
    let item: Value = serde_json::from_str(raw).ok()?;
    if item["type"] != "mcpToolCall"
        || item["server"] != "workbuddy"
        || item["tool"] != expected_tool
    {
        return None;
    }
    let kind = match expected_tool {
        "harvis_image_generate" => "image",
        "harvis_music_generate" => "music",
        "harvis_video_generate" => "video",
        _ => return None,
    };
    let result = item.pointer("/result/structuredContent")?;
    if result["desktop_action"] != "enqueue_harvis" || result["kind"] != kind {
        return None;
    }
    let id = uuid::Uuid::parse_str(result["job_id"].as_str()?)
        .ok()?
        .to_string();
    let args = item.get("arguments")?.as_object()?;
    let mut request = serde_json::Map::new();
    for (from, to) in [
        ("prompt", "prompt"),
        ("tags", "tags"),
        ("title", "title"),
        ("duration", "duration"),
        ("canvas_preset", "canvasPreset"),
        ("output_width", "outputWidth"),
        ("output_height", "outputHeight"),
        ("reference_urls", "referenceUrls"),
        ("reference_paths", "referencePaths"),
    ] {
        if let Some(value) = args.get(from) {
            request.insert(to.into(), value.clone());
        }
    }
    let has_reference_urls = request
        .get("referenceUrls")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    let has_reference_paths = request
        .get("referencePaths")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    if has_reference_urls || has_reference_paths {
        request.insert("mode".into(), json!("image"));
    }
    Some((id, kind.into(), Value::Object(request)))
}

pub fn enqueue_chat(
    state: AppState,
    session: String,
    turn_id: &str,
    tool: &str,
    raw: &str,
    workspace: Option<PathBuf>,
    require_save_approval: bool,
    generation: u64,
) {
    let Some((id, kind, request)) = turn_request(raw, tool) else {
        return;
    };
    let fingerprint = Sha256::digest(request.to_string().as_bytes());
    let call_key = format!("{turn_id}:{kind}:{fingerprint:x}");
    tauri::async_runtime::spawn(async move {
        if let Err(reason) = enqueue(
            &state,
            id,
            &kind,
            request,
            Some(session.clone()),
            Some(call_key),
            workspace,
            require_save_approval,
            generation,
        )
        .await
        {
            if ensure_current_session(generation).is_ok() {
                let _ = state
                    .app_handle
                    .emit(&format!("windows-harvis-error-{session}"), reason);
            }
        }
    });
}

fn is_remote_or_data_reference(value: &str) -> bool {
    let lower = value.trim().to_ascii_lowercase();
    lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("data:")
}

async fn resolve_image_references(request: &mut Value, generation: u64) -> Result<(), String> {
    let Some(obj) = request.as_object_mut() else {
        return Ok(());
    };
    let mut remote_urls = Vec::new();
    let mut local_paths = Vec::new();
    if let Some(items) = obj.get("referenceUrls").and_then(Value::as_array) {
        for item in items {
            let value = item
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("参考图地址必须是非空字符串。")?;
            if is_remote_or_data_reference(value) {
                remote_urls.push(value.to_string());
            } else {
                local_paths.push(value.to_string());
            }
        }
    }
    if let Some(items) = obj.remove("referencePaths").and_then(|v| match v {
        Value::Array(items) => Some(items),
        _ => None,
    }) {
        for item in items {
            let value = item
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or("本地参考图路径必须是非空字符串。")?;
            if is_remote_or_data_reference(value) {
                remote_urls.push(value.to_string());
            } else {
                local_paths.push(value.to_string());
            }
        }
    }
    if remote_urls.len() + local_paths.len() > 4 {
        return Err("最多可使用 4 张参考图。".into());
    }
    for local_path in local_paths {
        let uploaded_url =
            super::marketing::upload_creative_reference_file(&local_path, generation).await?;
        remote_urls.push(uploaded_url);
    }
    if !remote_urls.is_empty() {
        obj.insert("referenceUrls".into(), json!(remote_urls));
        obj.insert("mode".into(), json!("image"));
    }
    Ok(())
}

async fn enqueue(
    state: &AppState,
    id: String,
    kind: &str,
    mut request: Value,
    session_id: Option<String>,
    tool_id: Option<String>,
    workspace: Option<PathBuf>,
    require_save_approval: bool,
    generation: u64,
) -> Result<Value, String> {
    if !KINDS.contains(&kind) {
        return Err("不支持该创作类型。".into());
    }
    ensure_current_session(generation)?;
    let credential = Credential::load().await?;
    ensure_current_session(generation)?;
    let models = catalog(&credential).await?;
    let prompt = request["prompt"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("请填写创作提示词。")?
        .to_string();
    if prompt.len() > 16_000 {
        return Err("创作提示词过长，请缩短后重试。".into());
    }
    if kind == "image" {
        resolve_image_references(&mut request, credential.generation).await?;
    }
    let db = state.db.lock().await;
    credential.check()?;
    init(&db)?;
    if let Some(session) = &session_id {
        if db.get_session(session).map_err(error)?.is_none() {
            return Err("发起会话不存在。".into());
        }
    }
    let model = selected_model(&db, &credential.owner, kind)?
        .or_else(|| default_model(&models, kind).map(str::to_string))
        .filter(|name| valid_model(&models, kind, name))
        .ok_or("请在「渠道与 API」为此类型选择当前账号可用的 Harvis 模型。")?;
    let request = generation_body(&model, kind, &request)?;
    let job = Job {
        task_id: id,
        owner_id: credential.owner,
        session_id,
        tool_id,
        workspace,
        require_save_approval,
        save_authorized: false,
        kind: kind.to_string(),
        prompt,
        model,
        phase: "queued".into(),
        progress: None,
        upstream_id: None,
        result_url: None,
        local_path: None,
        error_message: None,
        query_error: None,
        adopted: None,
        rating: None,
        request,
        created_at: now(),
    };
    let created = write(&db, &job, true)?;
    drop(db);
    if created {
        let _ = state.app_handle.emit(CHANGE, ());
    }
    Ok(job.view())
}

async fn update(state: &AppState, job: &Job) -> Result<(), String> {
    let db = state.db.lock().await;
    if write(&db, job, false)? {
        let _ = state.app_handle.emit(CHANGE, ());
    }
    Ok(())
}

async fn submit(state: &AppState, credential: &Credential, job: &mut Job) -> Result<(), String> {
    credential.check()?;
    let client = client(90)?;
    job.phase = "submitting".into();
    update(state, job).await?;
    if credential.check().is_err() {
        job.phase = "queued".into();
        return update(state, job).await;
    }
    let response = client
        .post(format!("{HARMONY_API_BASE}/responses"))
        .header("Idempotency-Key", &job.task_id)
        .bearer_auth(&credential.key)
        .json(&job.request)
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => match response.json::<Value>().await {
            Ok(payload) if payload["id"].as_str().is_some_and(valid_response_id) => {
                job.upstream_id = payload["id"].as_str().map(str::to_string);
                apply_gateway_status(job, &payload);
            }
            _ => mark_unknown(job),
        },
        Ok(response)
            if response.status().is_client_error()
                && !matches!(response.status().as_u16(), 408 | 409) =>
        {
            job.phase = "failed".into();
            job.error_message = Some(gateway_error(response.status()));
        }
        _ => mark_unknown(job),
    }
    update(state, job).await
}

fn valid_response_id(value: &str) -> bool {
    value.starts_with("resp_")
        && (6..=160).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn mark_unknown(job: &mut Job) {
    job.phase = "unknown".into();
    job.error_message = Some(UNKNOWN.into());
}

fn apply_gateway_status(job: &mut Job, payload: &Value) {
    let result = task_result(
        payload,
        &job.kind,
        job.upstream_id.as_deref().unwrap_or_default(),
    );
    if let Some(progress) = result["progress"]
        .as_u64()
        .and_then(|p| u8::try_from(p).ok())
    {
        job.progress = job.progress.max(Some(progress));
    }
    job.query_error = None;
    match result["status"].as_str() {
        Some("succeeded") => {
            job.result_url = result["result_url"].as_str().map(str::to_string);
            if job.workspace.is_some() && job.session_id.is_some() {
                job.phase = "saving".into();
            } else {
                job.phase = "completed".into();
            }
        }
        Some("failed") => {
            job.phase = "failed".into();
            job.error_message = Some(
                result["error_message"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("网关报告生成失败。")
                    .chars()
                    .take(300)
                    .collect(),
            );
        }
        _ => job.phase = "generating".into(),
    }
}

fn apply_live_task_progress(job: &mut Job, progress: Option<u8>) {
    if job.phase != "generating" {
        return;
    }
    if let Some(value) = progress.filter(|&p| p > 0) {
        let clamped = value.min(99);
        job.progress = job.progress.max(Some(clamped));
    }
}

async fn fetch_task_progress(
    http: &reqwest::Client,
    credential: &Credential,
    task_id: &str,
) -> Option<u8> {
    let response = http
        .get(format!("{HARMONY_API_BASE}/tasks/{task_id}"))
        .bearer_auth(&credential.key)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let payload = response.json::<Value>().await.ok()?;
    reported_progress(&payload)
}

async fn poll(state: &AppState, credential: &Credential, job: &mut Job) -> Result<(), String> {
    credential.check()?;
    let id = job
        .upstream_id
        .as_deref()
        .filter(|id| valid_response_id(id))
        .ok_or("无效任务编号。")?
        .to_string();
    let http = client(20)?;
    let response = http
        .get(format!("{HARMONY_API_BASE}/responses/{id}"))
        .bearer_auth(&credential.key)
        .send()
        .await;
    match response {
        Ok(response) if response.status().is_success() => match response.json::<Value>().await {
            Ok(payload) => {
                apply_gateway_status(job, &payload);
                if job.phase == "generating" && reported_progress(&payload).is_none() {
                    if let Some(task_id) = task_progress_id(&payload, &id) {
                        let live = fetch_task_progress(&http, credential, &task_id).await;
                        apply_live_task_progress(job, live);
                    }
                }
            }
            Err(_) => job.query_error = Some("状态响应异常，稍后继续查询。".into()),
        },
        Ok(response) => job.query_error = Some(gateway_error(response.status())),
        Err(_) => job.query_error = Some("暂未获取生成状态，稍后继续查询。".into()),
    }
    update(state, job).await
}

fn workspace_directory(root: &Path) -> Result<PathBuf, String> {
    let canonical = root.canonicalize().map_err(error)?;
    if !root.is_absolute() || canonical != root || !root.is_dir() {
        return Err("发起会话的工作区已变更，未自动写入文件。".into());
    }
    let output = root.join("marketing-assets");
    if !output.exists() {
        match std::fs::create_dir(&output) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(error(e)),
        }
    }
    if !output.is_dir() || output.canonicalize().map_err(error)? != output {
        return Err("工作区成品目录重定向到了其他位置，未写入文件。".into());
    }
    Ok(output)
}

fn artifact_type(kind: &str) -> &'static str {
    match kind {
        "music" => "audio",
        "video" => "video",
        _ => "image",
    }
}

async fn deliver(state: &AppState, credential: &Credential, job: &mut Job) -> Result<(), String> {
    credential.check()?;
    if !job.save_authorized
        && (job.require_save_approval || state.settings.lock().await.confirm_file_writes)
    {
        job.phase = "awaiting_save".into();
        return update(state, job).await;
    }
    let result = async {
        let root = job.workspace.as_deref().ok_or("会话无可写工作区。")?;
        let dir = workspace_directory(root)?;
        let session = job.session_id.as_deref().ok_or("无发起会话。")?;
        let url = job.result_url.as_deref().ok_or("成品下载地址暂不可用。")?;
        if state.db.lock().await.get_session(session).map_err(error)?.is_none() {
            return Err("发起会话已删除，未写入其工作区。".into());
        }
        let path = super::harvis_generate::save_queued_media(
            url, &dir, &job.task_id, artifact_type(&job.kind), credential.generation
        ).await?;
        credential.check()?;
        let path = display_path(&path);
        let db = state.db.lock().await;
        credential.check()?;
        let name = path.file_name().and_then(|s| s.to_str()).ok_or("成品名称不可用。")?;
        let existing: i64 = db.conn.query_row(
            "SELECT count(*) FROM session_artifacts WHERE session_id=?1 AND source_tool='harvis' AND tool_use_id=?2",
            params![session,job.task_id], |r| r.get(0),
        ).map_err(error)?;
        if existing == 0 {
            let artifact = db.add_session_artifact(session,name,artifact_type(&job.kind),path.to_str(),
                "Harvis 创作成品",Some("harvis"),Some(&job.task_id),None).map_err(error)?;
            let _ = state.app_handle.emit(&format!("session_artifacts_updated_{session}"), artifact);
        }
        Ok::<_,String>(path)
    }.await;
    match result {
        Ok(path) => job.local_path = Some(path),
        Err(reason) => {
            credential.check()?;
            job.query_error = Some(reason);
        }
    }
    job.phase = "completed".into();
    update(state, job).await
}

fn display_path(path: &Path) -> PathBuf {
    let input = path.to_string_lossy();
    if let Some(unc) = input.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    PathBuf::from(input.strip_prefix(r"\\?\").unwrap_or(&input))
}

pub fn start_worker(state: AppState) {
    tauri::async_runtime::spawn(async move {
        {
            let db = state.db.lock().await;
            if let Err(reason) = init(&db) {
                tracing::error!("Cannot initialize the Harvis queue: {reason}");
                return;
            }
            if let Ok(jobs) = load_jobs(&db, "WHERE phase='submitting'", &[]) {
                for mut job in jobs {
                    mark_unknown(&mut job);
                    let _ = write(&db, &job, false);
                }
            }
        }
        let mut running = tokio::task::JoinSet::new();
        let mut in_flight = std::collections::HashSet::new();
        loop {
            while let Some(result) = running.try_join_next() {
                if let Ok(id) = result {
                    in_flight.remove(&id);
                }
            }
            let due = now() - 3_000;
            if running.len() < 4 {
                let pending = {
                    let db = state.db.lock().await;
                    db.conn
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM windows_harvis_jobs
                         WHERE phase IN ('queued','generating','saving'))",
                            [],
                            |r| r.get::<_, bool>(0),
                        )
                        .unwrap_or(false)
                };
                if pending {
                    if let Ok(credential) = Credential::load().await {
                        let jobs = {
                            let db = state.db.lock().await;
                            load_jobs(
                                &db,"WHERE owner=?1 AND (phase IN ('queued','saving') OR (phase='generating' AND updated<=?2))
                                      ORDER BY (phase='queued') DESC,updated ASC LIMIT 20",
                                &[&credential.owner,&due],
                            ).unwrap_or_default()
                        };
                        for mut job in jobs {
                            if running.len() >= 4 {
                                break;
                            }
                            if !in_flight.insert(job.task_id.clone()) {
                                continue;
                            }
                            let credential = credential.clone();
                            let state = state.clone();
                            running.spawn(async move {
                                let result = match job.phase.as_str() {
                                    "queued" => submit(&state, &credential, &mut job).await,
                                    "generating" => poll(&state, &credential, &mut job).await,
                                    "saving" => deliver(&state, &credential, &mut job).await,
                                    _ => Ok(()),
                                };
                                if result.is_err() {
                                    tracing::warn!("Harvis task processing deferred");
                                }
                                job.task_id
                            });
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample_job() -> Job {
        serde_json::from_value(json!({
            "taskId":"id","ownerId":"owner","kind":"music","prompt":"intro","model":"test",
            "phase":"submitting","request":{},"createdAt":0,
            "sessionId":"session","toolId":"same-turn-and-payload"
        }))
        .unwrap()
    }

    #[test]
    fn persistent_queue_does_not_duplicate_a_turn_and_filters_by_account() {
        let db = Database {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
        };
        init(&db).unwrap();
        let mut job = sample_job();
        assert!(write(&db, &job, true).unwrap());
        job.task_id = "same-request-different-tool-response".into();
        assert!(!write(&db, &job, true).unwrap());
        assert_eq!(
            load_jobs(&db, "WHERE owner=?1", &[&"owner"]).unwrap().len(),
            1
        );
        assert!(load_jobs(&db, "WHERE owner=?1", &[&"other"])
            .unwrap()
            .is_empty());
    }

    #[test]
    fn gateway_progress_survives_missing_reports_and_completes_without_resubmitting() {
        let mut job = sample_job();
        job.upstream_id = Some("resp_test".into());
        apply_gateway_status(&mut job, &json!({"status":"in_progress","progress":"37%"}));
        assert_eq!(job.view()["progress"], 37);
        apply_gateway_status(&mut job, &json!({"status":"in_progress"}));
        assert_eq!(job.view()["progress"], 37);
        apply_gateway_status(
            &mut job,
            &json!({"status":"completed","audio_url":"https://cdn.example/audio.mp3"}),
        );
        assert_eq!(job.view()["status"], "succeeded");
    }

    #[test]
    fn live_task_progress_ignores_zero_clamps_in_progress_and_stays_monotonic() {
        let mut job = sample_job();
        job.phase = "generating".into();
        apply_live_task_progress(&mut job, Some(0));
        assert_eq!(job.progress, None);
        apply_live_task_progress(&mut job, Some(66));
        assert_eq!(job.progress, Some(66));
        apply_live_task_progress(&mut job, Some(40));
        assert_eq!(job.progress, Some(66));
        apply_live_task_progress(&mut job, Some(100));
        assert_eq!(job.progress, Some(99));
    }
    #[test]
    fn only_trusted_managed_tools_enqueue_jobs() {
        let make = |server: &str| {
            json!({
                "type":"mcpToolCall","server":server,"tool":"harvis_image_generate",
                "arguments":{"prompt":"poster","canvas_preset":"vertical","model":"foreign"},
                "result":{"structuredContent":{"desktop_action":"enqueue_harvis","kind":"image",
                "job_id":"8d7f393c-5cfc-429f-813f-85f93fb91d32"}}
            })
            .to_string()
        };
        assert!(turn_request(&make("other"), "harvis_image_generate").is_none());
        let (_, kind, request) = turn_request(&make("workbuddy"), "harvis_image_generate").unwrap();
        assert_eq!(kind, "image");
        assert_eq!(request["canvasPreset"], "vertical");
        assert!(request.get("model").is_none());

        let with_local = json!({
            "type":"mcpToolCall","server":"workbuddy","tool":"harvis_image_generate",
            "arguments":{"prompt":"minimal watch poster","reference_paths":["C:/Users/yu536/watch.png"]},
            "result":{"structuredContent":{"desktop_action":"enqueue_harvis","kind":"image",
            "job_id":"8d7f393c-5cfc-429f-813f-85f93fb91d32"}}
        })
        .to_string();
        let (_, kind, req) = turn_request(&with_local, "harvis_image_generate").unwrap();
        assert_eq!(kind, "image");
        assert_eq!(req["mode"], "image");
        assert_eq!(req["referencePaths"], json!(["C:/Users/yu536/watch.png"]));
    }

    #[test]
    fn a_missing_or_ambiguous_acceptance_cannot_be_resubmitted() {
        let mut job = sample_job();
        mark_unknown(&mut job);
        assert_eq!(job.view()["phase"], "unknown");
        assert_eq!(job.view()["status"], "failed");
        assert!(!job.view().to_string().contains("upstream"));
    }
}
