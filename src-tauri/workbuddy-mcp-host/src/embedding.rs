use crate::HostContext;
use anyhow::{anyhow, Context, Result};
use serde_json::{json, Value};
use std::time::Duration;

fn read_config_json(context: &HostContext) -> Option<Value> {
    let raw = std::fs::read_to_string(context.app_data_dir.join("config.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn configured_model_for(context: &HostContext) -> Option<String> {
    if let Ok(model) = std::env::var("WORKBUDDY_MEMORY_EMBEDDING_MODEL") {
        let trimmed = model.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    read_config_json(context)?
        .get("memory_embedding_model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .map(str::to_string)
}

fn resolve_harmony_api_key(context: &HostContext) -> Result<String> {
    if let Ok(key) = std::env::var("HARMONY_API_KEY") {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    let settings = read_config_json(context)
        .ok_or_else(|| anyhow!("Harmony API Key is not configured for memory embeddings"))?;
    let encrypted = settings
        .get("harmony_api_key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow!("Harmony API Key is not configured for memory embeddings"))?;
    let store = crate::secrets::SecretStore::new(&context.app_data_dir)
        .context("Failed to initialize secret store for memory embeddings")?;
    let key = store.decrypt_hex(encrypted).unwrap_or_else(|_| encrypted.to_string());
    if key.trim().is_empty() {
        return Err(anyhow!("Harmony API Key is empty"));
    }
    Ok(key)
}

pub async fn embed_many(
    context: &HostContext,
    model: &str,
    inputs: &[String],
) -> Result<Vec<Vec<f32>>> {
    let key = resolve_harmony_api_key(context)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(25))
        .build()?;
    let response = client
        .post(format!("{}/embeddings", crate::service_urls::HARMONY_API_BASE))
        .bearer_auth(key)
        .json(&json!({"model": model, "input": inputs}))
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        return Err(anyhow!("Harmony embedding request failed with HTTP {status}"));
    }
    parse_embeddings(&response.json::<Value>().await?, inputs.len())
}

fn parse_embeddings(response: &Value, expected: usize) -> Result<Vec<Vec<f32>>> {
    let rows = response
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("embedding response has no data array"))?;
    if rows.len() != expected {
        return Err(anyhow!("embedding response count mismatch"));
    }
    let mut vectors = vec![Vec::new(); expected];
    for row in rows {
        let index = row
            .get("index")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("embedding response is missing an index"))? as usize;
        if index >= expected || !vectors[index].is_empty() {
            return Err(anyhow!("embedding response has duplicate or invalid indices"));
        }
        let values = row
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("embedding response has no vector"))?;
        vectors[index] = values
            .iter()
            .map(|value| {
                let number = value.as_f64().ok_or_else(|| anyhow!("invalid embedding value"))?;
                if !number.is_finite() {
                    return Err(anyhow!("non-finite embedding value"));
                }
                Ok(number as f32)
            })
            .collect::<Result<Vec<_>>>()?;
        if vectors[index].is_empty() {
            return Err(anyhow!("empty embedding vector"));
        }
    }
    if vectors.iter().any(Vec::is_empty) {
        return Err(anyhow!("embedding response is incomplete"));
    }
    Ok(vectors)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_indexed_embedding_response_in_input_order() {
        let response = json!({"data":[
            {"index":1,"embedding":[0.0,1.0]},
            {"index":0,"embedding":[1.0,0.0]}
        ]});
        assert_eq!(parse_embeddings(&response, 2).unwrap(), vec![vec![1.0, 0.0], vec![0.0, 1.0]]);
        assert!(parse_embeddings(&response, 1).is_err());
    }

    #[test]
    fn reads_embedding_model_and_encrypted_key_from_config_json() {
        let dir = std::env::temp_dir().join(format!("wb-emb-cfg-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = crate::secrets::SecretStore::new(&dir).unwrap();
        let enc = store.encrypt_hex("sk-test-harmony").unwrap();
        std::fs::write(
            dir.join("config.json"),
            json!({
                "memory_embedding_model": "Qwen/Qwen3-Embedding-8B",
                "harmony_api_key": enc,
            })
            .to_string(),
        )
        .unwrap();
        let ctx = HostContext::new(
            dir.clone(),
            dir.join("workbuddy.db"),
            None,
            vec![],
            "http://127.0.0.1:9".to_string(),
        );
        // Only check config.json path when env vars aren't overriding
        if std::env::var("WORKBUDDY_MEMORY_EMBEDDING_MODEL").is_err() {
            assert_eq!(
                configured_model_for(&ctx).as_deref(),
                Some("Qwen/Qwen3-Embedding-8B")
            );
        }
        if std::env::var("HARMONY_API_KEY").is_err() {
            assert_eq!(resolve_harmony_api_key(&ctx).unwrap(), "sk-test-harmony");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
