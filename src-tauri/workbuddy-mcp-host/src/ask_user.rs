use crate::{tool_success, HostContext};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::fs;
use std::time::{Duration, Instant};

pub(crate) const TOOL_NAME: &str = "ask_user";

pub(crate) fn tool_definition() -> Value {
    json!({
        "name": TOOL_NAME,
        "description": "Ask the user 1-3 structured clarifying questions with selectable options and/or a free-text input during execution. Use ONLY when there are genuinely distinct approaches to choose from or missing critical information that cannot be safely inferred. Do not ask routine questions.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "questions": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 3,
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "header": {"type": "string", "description": "Short section tag (2-8 chars)"},
                            "question": {"type": "string", "minLength": 1},
                            "multi_select": {"type": "boolean", "default": false},
                            "allow_other": {"type": "boolean", "default": true},
                            "options": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "label": {"type": "string", "minLength": 1},
                                        "description": {"type": "string"}
                                    },
                                    "required": ["label"],
                                    "additionalProperties": false
                                }
                            }
                        },
                        "required": ["question"],
                        "additionalProperties": false
                    }
                }
            },
            "required": ["questions"],
            "additionalProperties": false
        }
    })
}

pub(crate) async fn call(context: &HostContext, arguments: &Value) -> Result<Value> {
    let raw_questions = arguments
        .get("questions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow!("ask_user requires a non-empty questions array"))?;
    let mut normalized = Vec::with_capacity(raw_questions.len().min(3));
    for (idx, q) in raw_questions.iter().take(3).enumerate() {
        let question = q
            .get("question")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| anyhow!("question text is required"))?;
        let id = q
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("q{}", idx + 1));
        let header = q
            .get("header")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string);
        let multi_select = q.get("multi_select").and_then(Value::as_bool).unwrap_or(false);
        let allow_other = q.get("allow_other").and_then(Value::as_bool).unwrap_or(true);
        let options = q.get("options").and_then(Value::as_array).cloned();
        normalized.push(json!({
            "id": id,
            "header": header,
            "question": question,
            "multiSelect": multi_select,
            "isOther": allow_other,
            "options": options,
        }));
    }

    let directory = context.app_data_dir.join("ask_user_requests");
    fs::create_dir_all(&directory)?;
    let id = uuid::Uuid::new_v4().to_string();
    let request_path = directory.join(format!("{id}.request.json"));
    let response_path = directory.join(format!("{id}.response.json"));
    let temp_path = directory.join(format!("{id}.tmp"));
    fs::write(
        &temp_path,
        serde_json::to_vec(&json!({
            "requestId": id,
            "questions": normalized,
        }))?,
    )?;
    fs::rename(&temp_path, &request_path)?;

    let deadline = Instant::now() + Duration::from_secs(540);
    loop {
        if let Ok(raw) = fs::read(&response_path) {
            let _ = fs::remove_file(&response_path);
            let _ = fs::remove_file(&request_path);
            let response: Value = serde_json::from_slice(&raw)?;
            return tool_success(&response);
        }
        if Instant::now() >= deadline {
            let _ = fs::remove_file(&request_path);
            return tool_success(&json!({
                "cancelled": true,
                "reason": "timeout",
                "answers": {}
            }));
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}
