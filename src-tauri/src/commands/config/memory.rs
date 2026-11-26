use crate::store::{
    db::{Memory, MemorySaveExtras},
    vector, AppState, Database,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tauri::State;
use tokio::sync::Mutex;

#[derive(Debug, Serialize)]
pub struct MemoryHealth {
    pub total: usize,
    pub embedded: usize,
    pub work_shared: usize,
    pub private_count: usize,
    pub embedding_model: String,
    pub has_api_key: bool,
    pub polluted_heartbeat_count: usize,
}

#[derive(Debug, Serialize)]
pub struct MemoryList {
    pub memories: Vec<Memory>,
    pub total: usize,
    pub health: MemoryHealth,
}

#[derive(Debug, Serialize)]
pub struct RebuildEmbeddingsResult {
    pub indexed: usize,
    pub failed: usize,
    pub total_missing: usize,
}

#[derive(Debug, Serialize)]
pub struct CleanupPollutedResult {
    pub removed: usize,
}

async fn request_embeddings(
    api_key: &str,
    model: &str,
    inputs: &[String],
) -> Result<Vec<Vec<f32>>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(format!("{}/embeddings", crate::service_urls::HARMONY_API_BASE))
        .bearer_auth(api_key)
        .json(&json!({"model": model, "input": inputs}))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Embedding API returned HTTP {status}"));
    }
    let body: Value = response.json().await.map_err(|e| e.to_string())?;
    let rows = body
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| "Embedding response missing data array".to_string())?;
    if rows.len() != inputs.len() {
        return Err("Embedding response count mismatch".to_string());
    }
    let mut vectors = vec![Vec::new(); inputs.len()];
    for row in rows {
        let idx = row
            .get("index")
            .and_then(Value::as_u64)
            .ok_or_else(|| "Embedding row missing index".to_string())? as usize;
        if idx >= inputs.len() {
            return Err("Invalid embedding index".to_string());
        }
        let arr = row
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| "Embedding row missing vector".to_string())?;
        vectors[idx] = arr
            .iter()
            .filter_map(|v| v.as_f64().map(|n| n as f32))
            .collect();
    }
    Ok(vectors)
}

fn spawn_single_memory_embed(
    db: Arc<Mutex<Database>>,
    api_key: String,
    model: String,
    memory_id: String,
    content: String,
) {
    if api_key.trim().is_empty() || model.trim().is_empty() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        if let Ok(mut vectors) = request_embeddings(&api_key, &model, &[content]).await {
            if let Some(vec) = vectors.pop() {
                if !vec.is_empty() {
                    let bytes = vector::embedding_to_bytes(&vec);
                    let db_guard = db.lock().await;
                    let _ = db_guard.update_memory_embedding(&memory_id, &bytes);
                }
            }
        }
    });
}

#[tauri::command]
pub async fn list_memories(state: State<'_, AppState>) -> Result<MemoryList, String> {
    let (embedding_model, has_api_key) = {
        let settings = state.settings.lock().await;
        (
            settings.memory_embedding_model.trim().to_string(),
            !settings.harmony_api_key.trim().is_empty(),
        )
    };
    let db = state.db.lock().await;
    let memories = db.list_memories_for_owner("xiaoheng").map_err(|e| e.to_string())?;
    let (total, embedded, work_shared, polluted) = db
        .count_memory_stats("xiaoheng")
        .map_err(|e| e.to_string())?;
    let private_count = total.saturating_sub(work_shared);
    Ok(MemoryList {
        memories,
        total,
        health: MemoryHealth {
            total,
            embedded,
            work_shared,
            private_count,
            embedding_model,
            has_api_key,
            polluted_heartbeat_count: polluted,
        },
    })
}

#[tauri::command]
pub async fn add_memory(
    state: State<'_, AppState>,
    content: String,
    category: Option<String>,
    confidence: Option<f64>,
    kind: Option<String>,
    visibility: Option<String>,
) -> Result<Memory, String> {
    let memory = {
        let db = state.db.lock().await;
        db.save_memory_structured(
            &content,
            category.as_deref().unwrap_or("general"),
            confidence.unwrap_or(0.85),
            None,
            "xiaoheng",
            "private",
            "xiaoheng",
            None,
            MemorySaveExtras {
                kind,
                visibility,
                ..Default::default()
            },
        )
        .map_err(|e| e.to_string())?
    };
    let (api_key, model) = {
        let settings = state.settings.lock().await;
        (
            settings.harmony_api_key.clone(),
            settings.memory_embedding_model.trim().to_string(),
        )
    };
    spawn_single_memory_embed(
        state.db.clone(),
        api_key,
        model,
        memory.id.clone(),
        memory.content.clone(),
    );
    Ok(memory)
}

#[tauri::command]
pub async fn update_memory(
    state: State<'_, AppState>,
    memory_id: String,
    content: Option<String>,
    category: Option<String>,
    kind: Option<String>,
    visibility: Option<String>,
) -> Result<Memory, String> {
    let content_updated = content.as_deref().map(str::trim).is_some_and(|v| !v.is_empty());
    let memory = {
        let db = state.db.lock().await;
        db.update_memory(
            &memory_id,
            content.as_deref(),
            category.as_deref(),
            kind.as_deref(),
            visibility.as_deref(),
        )
        .map_err(|e| e.to_string())?
    };
    if content_updated {
        let (api_key, model) = {
            let settings = state.settings.lock().await;
            (
                settings.harmony_api_key.clone(),
                settings.memory_embedding_model.trim().to_string(),
            )
        };
        spawn_single_memory_embed(
            state.db.clone(),
            api_key,
            model,
            memory.id.clone(),
            memory.content.clone(),
        );
    }
    Ok(memory)
}

#[tauri::command]
pub async fn delete_memory(state: State<'_, AppState>, memory_id: String) -> Result<(), String> {
    let db = state.db.lock().await;
    db.delete_memory(&memory_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn clear_memories(state: State<'_, AppState>) -> Result<(), String> {
    let db = state.db.lock().await;
    db.clear_memories().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rebuild_memory_embeddings(
    state: State<'_, AppState>,
) -> Result<RebuildEmbeddingsResult, String> {
    let (api_key, model) = {
        let settings = state.settings.lock().await;
        (
            settings.harmony_api_key.clone(),
            settings.memory_embedding_model.trim().to_string(),
        )
    };
    if model.is_empty() {
        return Err("请先在「设置 → 模型与 API」中选择记忆向量（Embedding）模型。".into());
    }
    if api_key.trim().is_empty() {
        return Err("请先配置 Harmony API Key 后再重建向量索引。".into());
    }
    let missing = {
        let db = state.db.lock().await;
        db.list_memories_missing_embeddings("xiaoheng", 200)
            .map_err(|e| e.to_string())?
    };
    let total_missing = missing.len();
    let mut indexed = 0usize;
    let mut failed = 0usize;
    for chunk in missing.chunks(16) {
        let inputs: Vec<String> = chunk.iter().map(|(_, text)| text.clone()).collect();
        match request_embeddings(&api_key, &model, &inputs).await {
            Ok(vectors) => {
                let db = state.db.lock().await;
                for ((id, _), vec) in chunk.iter().zip(vectors.iter()) {
                    if vec.is_empty() {
                        failed += 1;
                    } else {
                        let bytes = vector::embedding_to_bytes(vec);
                        if db.update_memory_embedding(id, &bytes).is_ok() {
                            indexed += 1;
                        } else {
                            failed += 1;
                        }
                    }
                }
            }
            Err(_) => {
                failed += chunk.len();
            }
        }
    }
    Ok(RebuildEmbeddingsResult {
        indexed,
        failed,
        total_missing,
    })
}

#[tauri::command]
pub async fn cleanup_polluted_memories(
    state: State<'_, AppState>,
) -> Result<CleanupPollutedResult, String> {
    let db = state.db.lock().await;
    let removed = db
        .cleanup_polluted_heartbeat_memories()
        .map_err(|e| e.to_string())?;
    Ok(CleanupPollutedResult { removed })
}
