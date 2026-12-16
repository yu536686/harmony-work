//! Marketing portal integration.
//!
//! WorkBuddy keeps the marketing portal service on the public marketing host as the
//! source of truth for users, asset indexes, and campaign metrics. These
//! commands proxy authenticated requests from the desktop app so the WebView
//! does not have to fight CORS or browser cookie rules.

use crate::harvis_prompt::{compose_harvis_music_prompt, HarvisEvidenceCase, HarvisPromptInput};
use crate::store::secrets::SecretStore;
use crate::store::AppState;
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use reqwest::header::{CONTENT_DISPOSITION, CONTENT_TYPE, COOKIE, SET_COOKIE};
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;
use tauri::State;
use tokio::sync::Mutex;

static MARKETING_COOKIE: OnceLock<Mutex<Option<String>>> = OnceLock::new();
static SESSION_GENERATION: AtomicU64 = AtomicU64::new(0);
static SESSION_LOGGED_OUT: AtomicBool = AtomicBool::new(false);

fn cookie_store() -> &'static Mutex<Option<String>> {
    MARKETING_COOKIE.get_or_init(|| Mutex::new(None))
}

fn marketing_cookie_path() -> PathBuf {
    crate::app::logging::default_app_data_dir().join("marketing.session.cookie")
}

async fn load_persisted_cookie(path: &Path) -> Option<String> {
    let value = tokio::fs::read_to_string(path).await.ok()?;
    let value = value.trim().to_string();
    if value.is_empty() {
        return None;
    }

    // Older releases stored this session value in plaintext. Prefer the local
    // SecretStore value, but keep that legacy format readable for one upgrade.
    if let Ok(store) = SecretStore::new(path.parent()?) {
        if let Ok(decrypted) = store.decrypt_hex(&value) {
            return Some(decrypted);
        }
    }
    // A legacy plaintext cookie contains a name=value pair; corrupted ciphertext is not a cookie.
    value.contains('=').then_some(value)
}

async fn persist_cookie(cookie: &str) {
    let path = marketing_cookie_path();
    if let Some(parent) = path.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
    }
    let app_dir = crate::app::logging::default_app_data_dir();
    match SecretStore::new(&app_dir).and_then(|store| store.encrypt_hex(cookie)) {
        Ok(value) => {
            if let Err(error) = tokio::fs::write(path, value).await {
                tracing::warn!("Unable to persist marketing session: {}", error);
            }
        }
        Err(error) => tracing::warn!("Unable to encrypt marketing session: {}", error),
    }
}

async fn clear_persisted_cookie() {
    let _ = tokio::fs::remove_file(marketing_cookie_path()).await;
}

pub(crate) fn marketing_base_url() -> String {
    crate::service_urls::marketing_base_url()
}

pub(crate) fn marketing_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .user_agent("Harmony-Work/0.7 Marketing")
        .build()
        .map_err(|e| e.to_string())
}

pub(crate) async fn apply_cookie(req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    let (_, cookie) = cookie_snapshot().await;
    with_cookie(req, &cookie)
}

pub(crate) async fn cookie_snapshot() -> (u64, Option<String>) {
    let mut cookie = cookie_store().lock().await;
    if SESSION_LOGGED_OUT.load(Ordering::SeqCst) {
        return (SESSION_GENERATION.load(Ordering::SeqCst), None);
    }
    if cookie.is_none() {
        *cookie = load_persisted_cookie(&marketing_cookie_path()).await;
    }
    (SESSION_GENERATION.load(Ordering::SeqCst), cookie.clone())
}

fn with_cookie(req: reqwest::RequestBuilder, cookie: &Option<String>) -> reqwest::RequestBuilder {
    if let Some(cookie) = cookie {
        req.header(COOKIE, cookie)
    } else {
        req
    }
}

pub(crate) fn ensure_current_session(generation: u64) -> Result<(), String> {
    if generation != SESSION_GENERATION.load(Ordering::SeqCst) {
        return Err("账户会话已变更，请重试。".into());
    }
    Ok(())
}

async fn store_response_cookie(resp: &reqwest::Response, generation: u64) -> Result<(), String> {
    let cookies = resp
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .filter_map(|value| value.split(';').next())
        .filter(|value| !value.trim().is_empty())
        .map(str::trim)
        .map(str::to_string)
        .collect::<Vec<_>>();
    let mut stored = cookie_store().lock().await;
    ensure_current_session(generation)?;
    if !cookies.is_empty() && !SESSION_LOGGED_OUT.load(Ordering::SeqCst) {
        let cookie = cookies.join("; ");
        *stored = Some(cookie.clone());
        persist_cookie(&cookie).await;
    }
    Ok(())
}

async fn json_or_error(resp: reqwest::Response, label: &str) -> Result<Value, String> {
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("{label} returned HTTP {status}: {text}"));
    }
    serde_json::from_str(&text)
        .map_err(|e| format!("{label} response is not valid JSON: {e}; body={text}"))
}

fn harmony_workspace_default() -> String {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("harmony")
        .to_string_lossy()
        .to_string()
}

fn safe_file_name(name: &str) -> String {
    let cleaned = name
        .trim()
        .replace(['\\', '/', ':', '*', '?', '"', '<', '>', '|'], "_");
    if cleaned.is_empty() {
        "marketing-asset".to_string()
    } else {
        cleaned
    }
}

fn media_type_for_name(name: &str, fallback: Option<&str>) -> String {
    if let Some(value) = fallback.filter(|value| !value.trim().is_empty()) {
        return value.to_string();
    }
    match Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "pdf" => "application/pdf",
        "txt" | "md" | "csv" | "json" => "text/plain",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn filename_from_disposition(value: Option<&str>) -> Option<String> {
    let value = value?;
    for part in value.split(';').map(str::trim) {
        if let Some(raw) = part.strip_prefix("filename*=UTF-8''") {
            return urlencoding::decode(raw).ok().map(|value| value.to_string());
        }
        if let Some(raw) = part.strip_prefix("filename=") {
            return Some(raw.trim_matches('"').to_string());
        }
    }
    None
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingLoginRequest {
    email: String,
    password: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingAssetQuery {
    folder: Option<String>,
    asset_type: Option<String>,
    extension: Option<String>,
    format_group: Option<String>,
    content_class: Option<String>,
    include_auxiliary: Option<bool>,
    q: Option<String>,
    sort: Option<String>,
    limit: Option<u32>,
    offset: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingPrepareAssetRequest {
    asset_id: String,
    file_name: Option<String>,
    workspace_root: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingAssetDataUrlRequest {
    asset_id: String,
    file_name: Option<String>,
    max_bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingPreparedAsset {
    asset_id: String,
    file_name: String,
    media_type: String,
    local_path: String,
    source_url: String,
    byte_size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingAssetDataUrl {
    asset_id: String,
    file_name: String,
    media_type: String,
    data_url: String,
    byte_size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingCreativeReferenceUploadRequest {
    file_name: String,
    media_type: String,
    data_base64: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingSaveAssetRequest {
    asset_id: String,
    file_name: Option<String>,
    target_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingCreativeMusicPromptRequest {
    business_line: String,
    brand: String,
    watch_collection: String,
    model: Option<String>,
    theme: Option<String>,
    watch_style: Option<String>,
    desired_style: Option<String>,
    bpm: Option<u32>,
    duration: u32,
    #[serde(default)]
    details: BTreeMap<String, String>,
}

struct DownloadedMarketingAsset {
    file_name: String,
    media_type: String,
    source_url: String,
    bytes: Vec<u8>,
}

#[tauri::command]
pub async fn marketing_login(request: MarketingLoginRequest) -> Result<Value, String> {
    let generation = {
        let _cookie = cookie_store().lock().await;
        SESSION_LOGGED_OUT.store(false, Ordering::SeqCst);
        SESSION_GENERATION.fetch_add(1, Ordering::SeqCst) + 1
    };
    let client = marketing_client()?;
    let resp = client
        .post(format!("{}/api/auth/login", marketing_base_url()))
        .json(&json!({"email": request.email, "password": request.password}))
        .send()
        .await
        .map_err(|e| format!("Marketing login request failed: {e}"))?;
    store_response_cookie(&resp, generation).await?;
    json_or_error(resp, "Marketing login").await
}

#[tauri::command]
pub async fn marketing_logout() -> Result<Value, String> {
    logout_with(
        cookie_store(),
        &marketing_cookie_path(),
        |cookie| async move {
            let client = marketing_client()?;
            let mut req = client.post(format!("{}/api/auth/logout", marketing_base_url()));
            if let Some(cookie) = cookie {
                req = req.header(COOKIE, cookie);
            }
            let resp = req
                .send()
                .await
                .map_err(|e| format!("Marketing logout request failed: {e}"))?;
            json_or_error(resp, "Marketing logout").await
        },
    )
    .await
}

async fn logout_with<F, R>(
    store: &Mutex<Option<String>>,
    path: &Path,
    remote: F,
) -> Result<Value, String>
where
    F: FnOnce(Option<String>) -> R,
    R: std::future::Future<Output = Result<Value, String>>,
{
    let mut stored = store.lock().await;
    let cookie = if stored.is_some() {
        stored.take()
    } else if !SESSION_LOGGED_OUT.load(Ordering::SeqCst) {
        load_persisted_cookie(path).await
    } else {
        None
    };
    SESSION_GENERATION.fetch_add(1, Ordering::SeqCst);
    SESSION_LOGGED_OUT.store(true, Ordering::SeqCst);
    // Clear memory and disk before constructing a client or performing any network work.
    let removed = tokio::fs::remove_file(path).await;
    if let Err(error) = removed {
        if error.kind() != std::io::ErrorKind::NotFound {
            tokio::fs::write(path, "")
                .await
                .map_err(|error| format!("无法清除本地登录凭据：{error}"))?;
        }
    }
    drop(stored);
    match remote(cookie).await {
        Ok(value) => Ok(value),
        Err(error) => {
            tracing::warn!(
                "Remote logout unavailable; local session cleared: {}",
                error
            );
            Ok(json!({"ok":true, "localSessionCleared":true, "remoteLogout":false}))
        }
    }
}

#[tauri::command]
pub async fn marketing_me() -> Result<Value, String> {
    let client = marketing_client()?;
    let (generation, cookie) = cookie_snapshot().await;
    let req = with_cookie(
        client.get(format!("{}/api/auth/me", marketing_base_url())),
        &cookie,
    );
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Marketing me request failed: {e}"))?;
    store_response_cookie(&resp, generation).await?;
    json_or_error(resp, "Marketing me").await
}

pub(crate) async fn active_harvis_account() -> Result<(u64, String), String> {
    let (generation, cookie) = cookie_snapshot().await;
    if cookie.is_none() {
        return Err("请先登录 Harmony 账号。".into());
    }
    let response = marketing_me().await.map_err(|_| "暂时无法验证 Harmony 账号，请重新登录或检查网络。".to_string())?;
    ensure_current_session(generation)?;
    let user = response.get("user").ok_or("未找到登录的 Harmony 账号。")?;
    match user.get("approvalStatus").and_then(Value::as_str) {
        Some("active") => (),
        Some("pending") => return Err("Harmony 账号尚未激活。".into()),
        _ => return Err("Harmony 账号不可用，请联系管理员。".into()),
    }
    let owner = user.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or("账户标识不可用。")?;
    Ok((generation, owner.to_string()))
}

pub(crate) async fn active_harvis_credentials() -> Result<(u64, String, String), String> {
    let (generation, owner) = active_harvis_account().await?;
    let (_, cookie) = cookie_snapshot().await;
    ensure_current_session(generation)?;
    let result = fetch_marketing_json_optional("/api/gateway/credentials", &cookie, generation).await;
    ensure_current_session(generation)?;
    let key = result.as_ref().and_then(normalize_account_gateway_key)
        .filter(|key| !key.trim().is_empty())
        .ok_or("暂时无法获取账号的个人 Harmony API Key，请重试；仍失败请联系管理员。")?;
    Ok((generation, owner, key))
}

#[tauri::command]
pub async fn marketing_asset_summary() -> Result<Value, String> {
    marketing_get_json("/api/assets/summary", Vec::new()).await
}

#[tauri::command]
pub async fn marketing_asset_folders() -> Result<Value, String> {
    marketing_get_json("/api/assets/folders", Vec::new()).await
}

#[tauri::command]
pub async fn marketing_asset_formats() -> Result<Value, String> {
    marketing_get_json("/api/assets/formats", Vec::new()).await
}

#[tauri::command]
pub async fn marketing_assets(query: MarketingAssetQuery) -> Result<Value, String> {
    let mut params = Vec::new();
    if let Some(value) = query.folder.filter(|v| !v.trim().is_empty()) {
        params.push(("folder".to_string(), value));
    }
    if let Some(value) = query.asset_type.filter(|v| !v.trim().is_empty()) {
        params.push(("type".to_string(), value));
    }
    if let Some(value) = query.extension.filter(|v| !v.trim().is_empty()) {
        params.push(("extension".to_string(), value));
    }
    if let Some(value) = query.format_group.filter(|v| !v.trim().is_empty()) {
        params.push(("formatGroup".to_string(), value));
    }
    if let Some(value) = query.content_class.filter(|v| !v.trim().is_empty()) {
        params.push(("contentClass".to_string(), value));
    }
    params.push((
        "includeAuxiliary".to_string(),
        query.include_auxiliary.unwrap_or(false).to_string(),
    ));
    if let Some(value) = query.q.filter(|v| !v.trim().is_empty()) {
        params.push(("q".to_string(), value));
    }
    if let Some(value) = query.sort.filter(|v| !v.trim().is_empty()) {
        params.push(("sort".to_string(), value));
    }
    params.push((
        "limit".to_string(),
        query.limit.unwrap_or(36).min(120).to_string(),
    ));
    params.push(("offset".to_string(), query.offset.unwrap_or(0).to_string()));
    let mut result = marketing_get_json("/api/assets", params).await?;
    let transfer = marketing_transfer_ticket().await.ok();
    if let Some(assets) = result.get_mut("assets").and_then(Value::as_array_mut) {
        for asset in assets {
            let preview_url = transfer
                .as_ref()
                .and_then(|ticket| {
                    asset
                        .get("id")
                        .and_then(Value::as_str)
                        .and_then(|id| direct_asset_url(ticket, id).ok())
                })
                .map(|url| url.to_string())
                .unwrap_or_default();
            asset["previewUrl"] = Value::String(preview_url);
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn marketing_campaign_summary(
    minutes: Option<u32>,
    platform: Option<String>,
) -> Result<Value, String> {
    let mut params = vec![(
        "minutes".to_string(),
        minutes.unwrap_or(1440).clamp(10, 10080).to_string(),
    )];
    if let Some(value) = platform.filter(|value| !value.trim().is_empty()) {
        params.push(("platform".to_string(), value));
    }
    marketing_get_json("/api/campaign/summary", params).await
}

#[tauri::command]
pub async fn marketing_douyin_accounts() -> Result<Value, String> {
    marketing_get_json("/api/douyin/accounts", Vec::new()).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarketingAccountOverview {
    pub user: Value,
    pub balance: Option<f64>,
    pub usage: Option<Value>,
    pub gateway_api_key: Option<String>,
}

fn normalize_account_balance(value: &Value) -> Option<f64> {
    value.get("balance").and_then(Value::as_f64)
}

fn normalize_account_usage(value: &Value) -> Option<Value> {
    value.get("stat").filter(|v| !v.is_null()).cloned()
}

fn normalize_account_gateway_key(value: &Value) -> Option<String> {
    value
        .get("gatewayApiKey")
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn build_account_overview(
    user: Value,
    balance: Option<Value>,
    usage: Option<Value>,
    credentials: Option<Value>,
) -> MarketingAccountOverview {
    MarketingAccountOverview {
        user,
        balance: balance.as_ref().and_then(normalize_account_balance),
        usage: usage.as_ref().and_then(normalize_account_usage),
        gateway_api_key: credentials.as_ref().and_then(normalize_account_gateway_key),
    }
}

async fn fetch_marketing_json_optional(
    path: &str,
    cookie: &Option<String>,
    generation: u64,
) -> Option<Value> {
    let client = marketing_client().ok()?;
    let req = with_cookie(
        client.get(format!("{}{}", marketing_base_url(), path)),
        cookie,
    );
    let resp = req.send().await.ok()?;
    store_response_cookie(&resp, generation).await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<Value>().await.ok()
}

/// 汇总门户账户、积分余额、网关用量和个人 Harmony API Key。
/// 身份接口失败（401/403）会清除过期会话并报错；非关键统计接口失败只降级为 `null`。
/// 该命令不持久化任何网关凭据，仅向当前调用返回结果。
#[tauri::command]
pub async fn marketing_account_overview() -> Result<MarketingAccountOverview, String> {
    let client = marketing_client()?;
    let (generation, cookie) = cookie_snapshot().await;
    let req = with_cookie(
        client.get(format!("{}/api/auth/me", marketing_base_url())),
        &cookie,
    );
    let resp = req
        .send()
        .await
        .map_err(|e| format!("账户信息请求失败：{e}"))?;
    store_response_cookie(&resp, generation).await?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        let mut stored = cookie_store().lock().await;
        ensure_current_session(generation)?;
        SESSION_GENERATION.fetch_add(1, Ordering::SeqCst);
        SESSION_LOGGED_OUT.store(true, Ordering::SeqCst);
        clear_persisted_cookie().await;
        *stored = None;
        return Err(format!("登录已过期（HTTP {status}），请重新登录"));
    }
    if !status.is_success() {
        return Err(format!("账户信息获取失败（HTTP {status}）：{text}"));
    }
    let me_value: Value =
        serde_json::from_str(&text).map_err(|e| format!("账户信息解析失败：{e}"))?;
    let user = me_value.get("user").cloned().unwrap_or(Value::Null);

    let (balance, usage, credentials) = tokio::join!(
        fetch_marketing_json_optional("/api/gateway/balance", &cookie, generation),
        fetch_marketing_json_optional("/api/gateway/usage", &cookie, generation),
        fetch_marketing_json_optional("/api/gateway/credentials", &cookie, generation),
    );

    ensure_current_session(generation)?;
    Ok(build_account_overview(user, balance, usage, credentials))
}

async fn marketing_get_json(path: &str, params: Vec<(String, String)>) -> Result<Value, String> {
    let client = marketing_client()?;
    let url = format!("{}{}", marketing_base_url(), path);
    let (generation, cookie) = cookie_snapshot().await;
    let req = with_cookie(client.get(url).query(&params), &cookie);
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Marketing request failed: {e}"))?;
    store_response_cookie(&resp, generation).await?;
    json_or_error(resp, "Marketing API").await
}

async fn marketing_post_json(path: &str, body: Value) -> Result<Value, String> {
    let client = marketing_client()?;
    let url = format!("{}{}", marketing_base_url(), path);
    let (generation, cookie) = cookie_snapshot().await;
    let req = with_cookie(client.post(url).json(&body), &cookie);
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Marketing request failed: {e}"))?;
    store_response_cookie(&resp, generation).await?;
    json_or_error(resp, "Marketing API").await
}

#[tauri::command]
pub async fn marketing_creative_jobs() -> Result<Value, String> {
    marketing_get_json("/api/creative/jobs", Vec::new()).await
}

#[tauri::command]
pub async fn marketing_creative_music_config() -> Result<Value, String> {
    marketing_get_json("/api/creative/music/config", Vec::new()).await
}

#[tauri::command]
pub async fn marketing_creative_job(job_id: String) -> Result<Value, String> {
    marketing_get_json(
        &format!("/api/creative/jobs/{}", urlencoding::encode(&job_id)),
        Vec::new(),
    )
    .await
}

#[tauri::command]
pub async fn marketing_creative_create_music(request: Value) -> Result<Value, String> {
    marketing_post_json("/api/creative/music/jobs", request).await
}

fn compact_prompt_field(value: &str, max_chars: usize) -> String {
    value.trim().chars().take(max_chars).collect()
}

fn omit_null_object_fields(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.retain(|_, field| !field.is_null());
    }
    value
}

#[tauri::command]
pub async fn marketing_creative_compose_music_prompt(
    state: State<'_, AppState>,
    request: MarketingCreativeMusicPromptRequest,
) -> Result<Value, String> {
    let business_line = compact_prompt_field(&request.business_line, 80);
    let brand = compact_prompt_field(&request.brand, 80);
    let watch_collection = compact_prompt_field(&request.watch_collection, 100);
    if business_line.is_empty() || brand.is_empty() || watch_collection.is_empty() {
        return Err("业务线、品牌和腕表系列不能为空".to_string());
    }
    let duration = request.duration.clamp(10, 360);
    let details = request
        .details
        .iter()
        .filter_map(|(key, value)| {
            let key = compact_prompt_field(key, 48);
            let value = compact_prompt_field(value, 240);
            (!key.is_empty() && !value.is_empty()).then_some((key, value))
        })
        .collect::<BTreeMap<_, _>>();
    let context = marketing_post_json(
        "/api/creative/music/assist-context",
        omit_null_object_fields(json!({
            "businessLine": business_line,
            "brand": brand,
            "collection": watch_collection,
            "model": request.model.as_deref().map(|value| compact_prompt_field(value, 120)).filter(|value| !value.is_empty()),
            "theme": request.theme.as_deref().map(|value| compact_prompt_field(value, 180)).filter(|value| !value.is_empty()),
            "watchStyle": request.watch_style.as_deref().map(|value| compact_prompt_field(value, 80)).filter(|value| !value.is_empty()),
            "desiredStyle": request.desired_style.as_deref().map(|value| compact_prompt_field(value, 120)).filter(|value| !value.is_empty()),
            "details": details,
        })),
    )
    .await?;
    let evidence_cases = context
        .get("evidenceCases")
        .cloned()
        .and_then(|value| serde_json::from_value::<Vec<HarvisEvidenceCase>>(value).ok())
        .unwrap_or_default();
    let settings = state.settings.lock().await.clone();
    let result = compose_harvis_music_prompt(
        &settings,
        HarvisPromptInput {
            business_line,
            brand,
            watch_collection,
            watch_style: request
                .watch_style
                .map(|value| compact_prompt_field(&value, 80)),
            desired_style: request
                .desired_style
                .map(|value| compact_prompt_field(&value, 120)),
            bpm: request.bpm.filter(|value| (40..=220).contains(value)),
            duration,
            campaign_context: details
                .iter()
                .map(|(key, value)| format!("{key}: {value}"))
                .collect(),
            evidence_cases,
        },
    )
    .await?;
    serde_json::to_value(result).map_err(|error| format!("提示词助手结果序列化失败：{error}"))
}

#[tauri::command]
pub async fn marketing_creative_create_image(request: Value) -> Result<Value, String> {
    marketing_post_json("/api/creative/image/jobs", request).await
}

#[tauri::command]
pub async fn marketing_creative_stage_for_chat(job_id: String) -> Result<Value, String> {
    marketing_post_json(
        &format!(
            "/api/creative/jobs/{}/stage-for-chat",
            urlencoding::encode(&job_id)
        ),
        json!({}),
    )
    .await
}

#[tauri::command]
pub async fn marketing_creative_adopt_music_artifact(
    job_id: String,
    artifact_id: String,
) -> Result<Value, String> {
    marketing_post_json(
        &format!(
            "/api/creative/music/jobs/{}/adopt",
            urlencoding::encode(&job_id)
        ),
        json!({ "artifactId": artifact_id }),
    )
    .await
}

#[tauri::command]
pub async fn marketing_creative_music_feedback(
    artifact_id: String,
    rating: u8,
    reason_tags: Vec<String>,
    comment: Option<String>,
    submit_to_knowledge: bool,
) -> Result<Value, String> {
    marketing_post_json(
        "/api/creative/music/feedback",
        json!({
            "artifactId": artifact_id,
            "rating": rating.clamp(1, 5),
            "reasonTags": reason_tags,
            "comment": comment.unwrap_or_default(),
            "submitToKnowledge": submit_to_knowledge,
        }),
    )
    .await
}

#[tauri::command]
pub async fn marketing_creative_admin_upsert_music_brand(request: Value) -> Result<Value, String> {
    marketing_post_json("/api/admin/creative/music/brands", request).await
}

#[tauri::command]
pub async fn marketing_creative_admin_upsert_music_business_line(
    request: Value,
) -> Result<Value, String> {
    marketing_post_json("/api/admin/creative/music/business-lines", request).await
}

async fn upload_creative_reference_bytes(
    file_name: &str,
    media_type: &str,
    bytes: Vec<u8>,
    expected_generation: Option<u64>,
) -> Result<Value, String> {
    if bytes.is_empty() || bytes.len() > 20 * 1024 * 1024 {
        return Err("Reference image must be between 1 byte and 20MB".to_string());
    }
    let part = Part::bytes(bytes)
        .file_name(safe_file_name(file_name))
        .mime_str(media_type)
        .map_err(|e| format!("Invalid reference image media type: {e}"))?;
    let form = Form::new().part("referenceImage", part);
    let client = marketing_client()?;
    let url = format!("{}/api/creative/reference-images", marketing_base_url());
    let (generation, cookie) = cookie_snapshot().await;
    if let Some(expected) = expected_generation {
        if generation != expected {
            return Err("营销工作台账号已切换，请重新提交参考图。".to_string());
        }
    }
    let req = with_cookie(client.post(url).multipart(form), &cookie);
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Reference image upload failed: {e}"))?;
    store_response_cookie(&resp, generation).await?;
    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        let body = resp.text().await.unwrap_or_default();
        if code == 413 {
            return Err("参考图文件过大，超出服务端上传限制，请压缩图片后重试。".to_string());
        }
        if code == 401 || code == 403 {
            return Err("营销工作台登录状态已失效，请重新登录后再试。".to_string());
        }
        if let Ok(json) = serde_json::from_str::<Value>(&body) {
            if let Some(msg) = json
                .get("error")
                .or_else(|| json.get("message"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Err(format!("参考图上传失败：{msg}"));
            }
        }
        let lower = body.to_ascii_lowercase();
        if lower.contains("<html") || lower.contains("<!doctype") {
            return Err(format!("参考图上传失败（服务端返回 HTTP {code}），请稍后重试。"));
        }
        let detail = body.trim();
        return Err(if detail.is_empty() {
            format!("参考图上传失败（HTTP {code}）。")
        } else {
            format!("参考图上传失败（HTTP {code}）：{}", detail.chars().take(180).collect::<String>())
        });
    }
    json_or_error(resp, "Reference image upload").await
}

pub(crate) fn normalize_local_reference_path(raw: &str) -> PathBuf {
    let trimmed = raw.trim().trim_matches('"');
    let without_file = if let Some(rest) = trimmed
        .strip_prefix("file:///")
        .or_else(|| trimmed.strip_prefix("FILE:///"))
    {
        let decoded = urlencoding::decode(rest)
            .map(|value| value.into_owned())
            .unwrap_or_else(|_| rest.to_string());
        if cfg!(windows) {
            decoded.replace('/', "\\")
        } else {
            format!("/{decoded}")
        }
    } else {
        trimmed.to_string()
    };
    let cleaned = without_file
        .strip_prefix(r"\\?\")
        .unwrap_or(&without_file);
    PathBuf::from(cleaned)
}

pub(crate) fn detect_reference_image_mime(bytes: &[u8], path: &Path) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    match path
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("webp") => Some("image/webp"),
        Some("gif") => Some("image/gif"),
        _ => None,
    }
}

#[cfg(any(windows, target_os = "macos"))]
pub(crate) async fn upload_creative_reference_file(
    raw_path: &str,
    expected_generation: u64,
) -> Result<String, String> {
    ensure_current_session(expected_generation)?;
    let path = normalize_local_reference_path(raw_path);
    let metadata = tokio::fs::metadata(&path)
        .await
        .map_err(|_| format!("无法读取参考图文件：{}", path.display()))?;
    if !metadata.is_file() {
        return Err(format!("参考图路径不是有效文件：{}", path.display()));
    }
    if metadata.len() == 0 || metadata.len() > 20 * 1024 * 1024 {
        return Err(format!(
            "参考图 {} 大小需在 1 字节至 20MB 之间。",
            path.file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("image")
        ));
    }
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("读取参考图失败：{e}"))?;
    let media_type = detect_reference_image_mime(&bytes, &path)
        .ok_or_else(|| "参考图仅支持 PNG、JPG、WEBP 或 GIF 格式。".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or("reference.png");
    let response = upload_creative_reference_bytes(
        file_name,
        media_type,
        bytes,
        Some(expected_generation),
    )
    .await?;
    ensure_current_session(expected_generation)?;
    let reference_url = response
        .get("referenceUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "参考图服务未返回可访问地址，请联系管理员更新服务。".to_string())?;
    Ok(crate::service_urls::migrate_public_service_url(reference_url))
}

#[tauri::command]
pub async fn marketing_creative_upload_reference(
    request: MarketingCreativeReferenceUploadRequest,
) -> Result<Value, String> {
    let bytes = BASE64_STANDARD
        .decode(request.data_base64.as_bytes())
        .map_err(|e| format!("Invalid reference image data: {e}"))?;
    upload_creative_reference_bytes(&request.file_name, &request.media_type, bytes, None).await
}

async fn marketing_transfer_ticket() -> Result<Value, String> {
    let client = marketing_client()?;
    let request =
        apply_cookie(client.get(format!("{}/api/assets/transfer", marketing_base_url()))).await;
    let response = request
        .send()
        .await
        .map_err(|e| format!("Marketing transfer authorization failed: {e}"))?;
    json_or_error(response, "Marketing transfer authorization").await
}

fn direct_transfer_url(ticket: &Value, path: &str, scope: &str) -> Result<reqwest::Url, String> {
    let origin = ticket["origin"]
        .as_str()
        .ok_or("Marketing transfer origin is missing")?;
    let credential = ticket[scope]
        .as_str()
        .ok_or_else(|| format!("Marketing {scope} is missing"))?;
    let mut url = reqwest::Url::parse(origin)
        .map_err(|e| format!("Invalid Marketing transfer origin: {e}"))?;
    if url.scheme() != "https" && !(cfg!(debug_assertions) && url.host_str() == Some("127.0.0.1")) {
        return Err("Marketing transfer origin must use HTTPS".to_string());
    }
    url.set_path(path);
    url.set_query(None);
    url.query_pairs_mut().append_pair("ticket", credential);
    Ok(url)
}

fn direct_asset_url(ticket: &Value, asset_id: &str) -> Result<reqwest::Url, String> {
    direct_transfer_url(
        ticket,
        &format!("/api/assets/direct/{}/file", urlencoding::encode(asset_id)),
        "readTicket",
    )
}

fn direct_upload_request(client: &reqwest::Client, ticket: &Value) -> Result<reqwest::RequestBuilder, String> {
    let origin = ticket["origin"].as_str().ok_or("Marketing transfer origin is missing")?;
    let mut url = super::watch_library::uploads::marketing_origin(origin)?;
    url.set_path("/api/assets/direct/upload");
    let credential = ticket["uploadTicket"].as_str().filter(|value| !value.is_empty()).ok_or("Marketing upload ticket is missing")?;
    Ok(client.post(url).bearer_auth(credential))
}

#[tauri::command]
pub async fn marketing_upload_assets(
    file_paths: Vec<String>,
    folder: Option<String>,
) -> Result<Value, String> {
    if file_paths.is_empty() || file_paths.len() > 8 {
        return Err("请选择 1 到 8 个文件上传".to_string());
    }
    let transfer = marketing_transfer_ticket().await?;
    let mut form = Form::new().text("folder", folder.unwrap_or_default());
    for path in file_paths {
        let file = Path::new(&path);
        let metadata = tokio::fs::metadata(file)
            .await
            .map_err(|e| format!("无法读取文件 {}：{e}", file.display()))?;
        if !metadata.is_file() || metadata.len() > 25 * 1024 * 1024 {
            return Err(format!("文件必须小于 25 MB：{}", file.display()));
        }
        let name = file
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("上传文件名无效")?;
        let bytes = tokio::fs::read(file)
            .await
            .map_err(|e| format!("无法读取文件 {}：{e}", file.display()))?;
        form = form.part("files", Part::bytes(bytes).file_name(name.to_string()));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;
    let response = direct_upload_request(&client, &transfer)?
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("素材上传失败：{e}"))?;
    json_or_error(response, "Marketing asset upload").await
}

async fn download_marketing_asset(
    asset_id: &str,
    requested_file_name: Option<&str>,
) -> Result<DownloadedMarketingAsset, String> {
    let ticket = marketing_transfer_ticket().await?;
    let source_url = direct_asset_url(&ticket, asset_id)?;
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(600))
        .user_agent("Harmony-Work/1.0.9 Marketing")
        .build()
        .map_err(|e| e.to_string())?;
    let req = client.get(source_url.clone());
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Marketing asset download failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!(
            "Marketing asset download returned HTTP {status}: {body}"
        ));
    }
    let content_type = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let disposition_name = resp
        .headers()
        .get(CONTENT_DISPOSITION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| filename_from_disposition(Some(value)));
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read Marketing asset bytes: {e}"))?
        .to_vec();
    let file_name = safe_file_name(
        requested_file_name
            .or(disposition_name.as_deref())
            .unwrap_or("marketing-asset"),
    );
    let media_type = media_type_for_name(&file_name, content_type.as_deref());
    Ok(DownloadedMarketingAsset {
        file_name,
        media_type,
        source_url: source_url.to_string(),
        bytes,
    })
}

fn save_target_path(target_path: &str) -> Result<PathBuf, String> {
    let target_path = target_path.trim();
    if target_path.is_empty() {
        return Err("保存路径不能为空".to_string());
    }
    let path = PathBuf::from(target_path);
    if !path.is_absolute() {
        return Err("保存路径必须是绝对路径".to_string());
    }
    if path
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.trim().is_empty())
        .is_none()
    {
        return Err("保存路径必须包含文件名".to_string());
    }
    Ok(path)
}

async fn save_marketing_asset_to_path(
    asset_id: &str,
    requested_file_name: Option<&str>,
    target_path: PathBuf,
) -> Result<MarketingPreparedAsset, String> {
    let asset = download_marketing_asset(asset_id, requested_file_name).await?;
    if let Some(parent) = target_path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("无法创建保存目录：{e}"))?;
    }
    tokio::fs::write(&target_path, &asset.bytes)
        .await
        .map_err(|e| format!("无法保存创作成品：{e}"))?;
    Ok(MarketingPreparedAsset {
        asset_id: asset_id.to_string(),
        file_name: asset.file_name,
        media_type: asset.media_type,
        local_path: target_path.to_string_lossy().to_string(),
        source_url: asset.source_url,
        byte_size: asset.bytes.len() as u64,
    })
}

#[tauri::command]
pub async fn marketing_asset_data_url(
    request: MarketingAssetDataUrlRequest,
) -> Result<MarketingAssetDataUrl, String> {
    let asset = download_marketing_asset(&request.asset_id, request.file_name.as_deref()).await?;
    let max_bytes = request
        .max_bytes
        .unwrap_or(12 * 1024 * 1024)
        .clamp(128 * 1024, 40 * 1024 * 1024);
    if asset.bytes.len() as u64 > max_bytes {
        return Err(format!(
            "素材过大，无法内联预览（{} bytes > {} bytes）。请使用“打开文件”。",
            asset.bytes.len(),
            max_bytes
        ));
    }
    let encoded = BASE64_STANDARD.encode(&asset.bytes);
    Ok(MarketingAssetDataUrl {
        asset_id: request.asset_id,
        file_name: asset.file_name,
        media_type: asset.media_type.clone(),
        data_url: format!("data:{};base64,{}", asset.media_type, encoded),
        byte_size: asset.bytes.len() as u64,
    })
}

#[tauri::command]
pub async fn marketing_save_asset(
    request: MarketingSaveAssetRequest,
) -> Result<MarketingPreparedAsset, String> {
    let target_path = save_target_path(&request.target_path)?;
    save_marketing_asset_to_path(&request.asset_id, request.file_name.as_deref(), target_path).await
}

#[tauri::command]
pub async fn marketing_prepare_asset_for_chat(
    request: MarketingPrepareAssetRequest,
) -> Result<MarketingPreparedAsset, String> {
    let asset = download_marketing_asset(&request.asset_id, request.file_name.as_deref()).await?;
    let workspace = request
        .workspace_root
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(harmony_workspace_default()));
    let dir = workspace.join("marketing-assets");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("Failed to create marketing asset cache dir: {e}"))?;
    let local_path = dir.join(&asset.file_name);
    tokio::fs::write(&local_path, &asset.bytes)
        .await
        .map_err(|e| format!("Failed to save marketing asset: {e}"))?;
    Ok(MarketingPreparedAsset {
        asset_id: request.asset_id,
        file_name: asset.file_name,
        media_type: asset.media_type,
        local_path: local_path.to_string_lossy().to_string(),
        source_url: asset.source_url,
        byte_size: asset.bytes.len() as u64,
    })
}

#[tauri::command]
pub async fn marketing_creative_save_to_workspace(
    job_id: String,
    workspace_root: Option<String>,
) -> Result<Value, String> {
    let staged = marketing_creative_stage_for_chat(job_id.clone()).await?;
    let asset_ids = staged
        .get("assetIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "创作任务没有可保存的成品".to_string())?;
    if asset_ids.is_empty() {
        return Err("创作任务没有可保存的成品".to_string());
    }
    let job = marketing_creative_job(job_id).await?;
    let artifacts = job
        .get("job")
        .and_then(|value| value.get("artifacts"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut saved = Vec::new();
    for asset_id in asset_ids.iter().filter_map(Value::as_str) {
        let file_name = artifacts
            .iter()
            .find(|artifact| artifact.get("assetId").and_then(Value::as_str) == Some(asset_id))
            .and_then(|artifact| artifact.get("fileName"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let saved_asset = marketing_prepare_asset_for_chat(MarketingPrepareAssetRequest {
            asset_id: asset_id.to_string(),
            file_name,
            workspace_root: workspace_root.clone(),
        })
        .await?;
        saved.push(saved_asset);
    }
    Ok(json!({ "job": staged.get("job").cloned(), "saved": saved }))
}

#[cfg(test)]
mod tests {
    use super::{
        build_account_overview, direct_asset_url, direct_transfer_url, direct_upload_request, normalize_account_balance,
        normalize_account_gateway_key, normalize_account_usage, omit_null_object_fields,
        save_target_path,
    };

    #[test]
    fn direct_upload_sends_ticket_only_as_authorization() {
        let client = reqwest::Client::new();
        let ticket = json!({"origin":"https://media.harmonywatch.cn:8443","uploadTicket":"upload-secret"});
        let request = direct_upload_request(&client, &ticket).unwrap().build().unwrap();
        assert_eq!(request.headers().get(reqwest::header::AUTHORIZATION).unwrap(), "Bearer upload-secret");
        assert!(request.url().query().is_none());
        assert!(!request.url().as_str().contains("upload-secret"));
        let untrusted = json!({"origin":"https://other.example","uploadTicket":"upload-secret"});
        assert!(direct_upload_request(&client, &untrusted).is_err());
    }
    use serde_json::{json, Value};

    #[tokio::test]
    async fn account_settings_old_response_cookie_is_rejected() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = [0; 2048];
            let _ = stream.read(&mut buffer).await.unwrap();
            stream.write_all(b"HTTP/1.1 200 OK\r\nSet-Cookie: session=old-account\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").await.unwrap();
        });
        let old = super::SESSION_GENERATION
            .load(std::sync::atomic::Ordering::SeqCst)
            .wrapping_sub(1);
        let response = reqwest::Client::new()
            .get(format!("http://{address}"))
            .send()
            .await
            .unwrap();
        assert!(super::store_response_cookie(&response, old).await.is_err());
        server.await.unwrap();
    }

    #[tokio::test]
    async fn account_settings_offline_logout_clears_local_session_first() {
        let dir = std::env::temp_dir().join(format!("harmony-logout-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let path = dir.join("session.cookie");
        tokio::fs::write(&path, "persisted-session").await.unwrap();
        let store = tokio::sync::Mutex::new(Some("session-A".to_string()));
        let result = super::logout_with(&store, &path, |cookie| {
            let store = &store;
            let path = &path;
            async move {
                assert_eq!(cookie.as_deref(), Some("session-A"));
                assert!(
                    store.lock().await.is_none(),
                    "local memory must clear before network"
                );
                assert!(!path.exists(), "persisted cookie must clear before network");
                Err("offline".into())
            }
        })
        .await;
        assert!(result.is_ok(), "offline logout must still complete locally");
        assert!(store.lock().await.is_none());
        assert!(!path.exists());
        tokio::fs::remove_dir_all(dir).await.unwrap();
    }

    #[test]
    fn direct_asset_url_keeps_the_scope_and_escapes_the_asset_id() {
        let ticket = json!({
            "origin": "https://media.harmonywatch.cn",
            "readTicket": "read-only",
            "uploadTicket": "upload-only"
        });
        let url = direct_asset_url(&ticket, "a/b").unwrap();
        assert_eq!(url.path(), "/api/assets/direct/a%2Fb/file");
        assert_eq!(
            url.query_pairs()
                .find(|(key, _)| key == "ticket")
                .unwrap()
                .1,
            "read-only"
        );
        let upload =
            direct_transfer_url(&ticket, "/api/assets/direct/upload", "uploadTicket").unwrap();
        assert_eq!(
            upload
                .query_pairs()
                .find(|(key, _)| key == "ticket")
                .unwrap()
                .1,
            "upload-only"
        );
    }

    #[test]
    fn direct_transfer_rejects_plain_http() {
        let ticket = json!({"origin": "http://media.harmonywatch.cn", "readTicket": "secret"});
        assert!(direct_asset_url(&ticket, "asset").is_err());
    }

    #[test]
    fn direct_asset_url_preserves_nonstandard_https_port() {
        let ticket = json!({
            "origin": "https://media.harmonywatch.cn:8443",
            "readTicket": "read-only"
        });
        let url = direct_asset_url(&ticket, "asset").unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("media.harmonywatch.cn"));
        assert_eq!(url.port(), Some(8443));
    }

    #[test]
    fn accepts_an_absolute_user_selected_save_target() {
        #[cfg(target_os = "windows")]
        let expected = r"C:\Users\Admin\Desktop\Harvis 成品.mp3";
        #[cfg(not(target_os = "windows"))]
        let expected = "/tmp/Harvis 成品.mp3";
        let path = save_target_path(expected).unwrap();
        assert_eq!(path.to_string_lossy(), expected);
    }

    #[test]
    fn rejects_a_relative_save_target() {
        assert!(save_target_path("Harvis 成品.mp3").is_err());
    }

    #[test]
    fn omits_null_optional_fields_from_marketing_payloads() {
        let payload = omit_null_object_fields(json!({
            "businessLine": "腕表如诗",
            "model": null,
            "theme": "节日礼赠"
        }));
        assert_eq!(payload.get("model"), None);
        assert_eq!(
            payload.get("theme").and_then(Value::as_str),
            Some("节日礼赠")
        );
    }

    #[test]
    fn normalizes_account_balance_to_number() {
        assert_eq!(
            normalize_account_balance(&json!({"balance": 12.5, "quota": 6250000})),
            Some(12.5)
        );
        assert_eq!(
            normalize_account_balance(&json!({"balance": null, "message": "尚未开通中转站账号"})),
            None
        );
    }

    #[test]
    fn normalizes_account_usage_and_drops_absent_stat() {
        let stat = normalize_account_usage(&json!({
            "stat": {"quota": 100, "request_count": 3},
            "logs": []
        }));
        assert_eq!(stat, Some(json!({"quota": 100, "request_count": 3})));

        let absent = normalize_account_usage(&json!({
            "stat": null,
            "logs": [],
            "message": "尚未开通中转站账号"
        }));
        assert_eq!(absent, None);
    }

    #[test]
    fn normalizes_account_gateway_key_and_ignores_null() {
        assert_eq!(
            normalize_account_gateway_key(&json!({
                "gatewayUserId": 1,
                "gatewayApiKey": "sk-test",
                "baseUrl": "https://api.harmonywatch.cn:13001"
            }))
            .as_deref(),
            Some("sk-test")
        );
        assert_eq!(
            normalize_account_gateway_key(&json!({"gatewayApiKey": null})),
            None
        );
    }

    #[test]
    fn builds_account_overview_with_partial_failures() {
        let overview = build_account_overview(
            json!({"id": "u1", "name": "张三", "email": "a@b.c", "userRole": "admin", "approvalStatus": "active"}),
            Some(json!({"balance": 8.0})),
            None,
            Some(json!({"gatewayApiKey": "sk-123"})),
        );

        assert_eq!(overview.balance, Some(8.0));
        assert_eq!(overview.usage, None);
        assert_eq!(overview.gateway_api_key.as_deref(), Some("sk-123"));
        assert_eq!(
            overview.user.get("name").and_then(Value::as_str),
            Some("张三")
        );

        // 序列化后的账户概览可被前端直接读取，且 key 只存在于内存返回值中。
        let serialized = serde_json::to_value(&overview).unwrap();
        assert_eq!(
            serialized.get("gatewayApiKey").and_then(Value::as_str),
            Some("sk-123")
        );
        assert_eq!(serialized.get("usage"), Some(&Value::Null));
    }

    #[test]
    fn normalizes_windows_extended_and_file_uri_reference_paths() {
        use super::{detect_reference_image_mime, normalize_local_reference_path};
        use std::path::{Path, PathBuf};
        let stripped = normalize_local_reference_path(r"\\?\C:\Users\yu536\watch.png");
        assert_eq!(stripped, PathBuf::from(r"C:\Users\yu536\watch.png"));
        let decoded = normalize_local_reference_path("file:///C:/Users/yu536/%E6%AC%A7%E7%B1%B3%E8%8C%84.png");
        if cfg!(windows) {
            assert_eq!(decoded, PathBuf::from(r"C:\Users\yu536\欧米茄.png"));
        }
        assert_eq!(
            detect_reference_image_mime(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A], Path::new("x.bin")),
            Some("image/png")
        );
        assert_eq!(
            detect_reference_image_mime(b"plain-text", Path::new("notes.txt")),
            None
        );
    }
}
