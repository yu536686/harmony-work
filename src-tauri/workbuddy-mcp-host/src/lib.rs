use anyhow::{anyhow, Context, Result};
use chrono::Utc;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

mod harvis;
mod ask_user;
mod embedding;
#[path = "../../shared/harvis_responses.rs"]
mod harvis_responses;
mod im;
mod mobile_share;
mod office;
mod process;
mod skills;
#[cfg(any(windows, target_os = "macos", test))]
mod web_search;
#[path = "../../src/store/vector.rs"]
mod vector;
#[path = "../../src/store/secrets.rs"]
mod secrets;
#[path = "../../shared/service_urls.rs"]
mod service_urls;

#[derive(Debug, Clone)]
pub struct HostContext {
    pub app_data_dir: PathBuf,
    pub database_path: PathBuf,
    pub legacy_database_path: Option<PathBuf>,
    pub skills_roots: Vec<PathBuf>,
    pub marketing_base_url: String,
    pub mobile_share_capability: Option<String>,
}

impl HostContext {
    pub fn new(
        app_data_dir: PathBuf,
        database_path: PathBuf,
        legacy_database_path: Option<PathBuf>,
        skills_roots: Vec<PathBuf>,
        marketing_base_url: String,
    ) -> Self {
        Self {
            app_data_dir,
            database_path,
            legacy_database_path,
            skills_roots,
            marketing_base_url,
            mobile_share_capability: None,
        }
    }

    pub(crate) fn marketing_cookie_path(&self) -> PathBuf {
        std::env::var_os("WORKBUDDY_MARKETING_SESSION_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.app_data_dir.clone())
            .join("marketing.session.cookie")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MemoryRecord {
    id: String,
    owner_id: String,
    content: String,
    category: String,
    kind: String,
    visibility: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SkillRecord {
    name: String,
    description: String,
    path: String,
}

#[derive(Debug, Deserialize, Default)]
struct SkillFrontmatter {
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
}

pub async fn handle_request(context: &HostContext, request: &Value) -> Option<Value> {
    let id = request.get("id")?.clone();
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "initialize" => Ok(initialize_result(request)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({"tools": tool_definitions(context)})),
        "tools/call" => call_tool(context, request.get("params").unwrap_or(&Value::Null)).await,
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {"code": -32601, "message": format!("Method not found: {method}")}
            }));
        }
    };
    Some(match result {
        Ok(result) => json!({"jsonrpc":"2.0", "id":id, "result":result}),
        Err(error) => json!({"jsonrpc":"2.0", "id":id, "result":tool_error(error.to_string())}),
    })
}

fn initialize_result(request: &Value) -> Value {
    let requested = request
        .pointer("/params/protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or("2025-06-18");
    json!({
        "protocolVersion": requested,
        "capabilities": {
            "tools": {"listChanged": false},
            "resources": {"subscribe": false, "listChanged": false}
        },
        "serverInfo": {
            "name": "workbuddy-mcp-host",
            "title": "Harmony Work MCP Host",
            "version": env!("CARGO_PKG_VERSION")
        }
    })
}

fn tool_definitions(context: &HostContext) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "memory_search",
            "description": "Search Xiaoheng long-term memory semantically and by keywords. Returns matching memory IDs, kind, visibility, category, content, and timestamps. Use before appending to avoid duplicates.",
            "inputSchema": {
                "type":"object",
                "properties": {
                    "query":{"type":"string","minLength":1,"description":"Keyword, phrase, or semantic query to search"},
                    "owner_id":{"type":"string","default":"xiaoheng"},
                    "visibility":{"type":"string","enum":["all","private","work_shared"],"default":"all","description":"Filter by memory visibility. Group chats MUST pass work_shared."},
                    "limit":{"type":"integer","minimum":1,"maximum":50,"default":10}
                },
                "required":["query"],
                "additionalProperties":false
            }
        }),
        json!({
            "name": "memory_append",
            "description": "Save or merge one durable user preference, project fact, decision, or corrected lesson to Xiaoheng long-term memory. Automatically merges near-duplicate memories. Do not store secrets or transient task progress.",
            "inputSchema": {
                "type":"object",
                "properties": {
                    "content":{"type":"string","minLength":1,"maxLength":8000},
                    "category":{"type":"string","default":"general"},
                    "kind":{"type":"string","enum":["fact","preference","decision","error_learned","open_item"],"default":"fact"},
                    "visibility":{"type":"string","enum":["private","work_shared"],"default":"private","description":"Use work_shared for shareable work/project knowledge usable by the owner's group work avatar; use private for personal preferences or sensitive context."},
                    "source_session_id":{"type":"string"},
                    "owner_id":{"type":"string","default":"xiaoheng"}
                },
                "required":["content"],
                "additionalProperties":false
            }
        }),
        json!({
            "name": "memory_update",
            "description": "Update an existing long-term memory by ID when a fact, preference, or decision changes. Re-indexes its embedding automatically.",
            "inputSchema": {
                "type":"object",
                "properties": {
                    "id":{"type":"string","minLength":1},
                    "content":{"type":"string","minLength":1,"maxLength":8000},
                    "category":{"type":"string"},
                    "kind":{"type":"string","enum":["fact","preference","decision","error_learned","open_item"]},
                    "visibility":{"type":"string","enum":["private","work_shared"]}
                },
                "required":["id"],
                "additionalProperties":false
            }
        }),
        json!({
            "name": "memory_delete",
            "description": "Delete an obsolete or incorrect long-term memory by ID.",
            "inputSchema": {
                "type":"object",
                "properties": {
                    "id":{"type":"string","minLength":1}
                },
                "required":["id"],
                "additionalProperties":false
            }
        }),
        json!({
            "name": "skill_list",
            "description": "List installed WorkBuddy skills from all configured skill roots. Returns each skill name, description, and SKILL.md path.",
            "inputSchema": {"type":"object","properties":{},"additionalProperties":false}
        }),
        json!({
            "name": "skill_search",
            "description": "Search installed WorkBuddy skills by name or description before choosing a workflow.",
            "inputSchema": {
                "type":"object",
                "properties":{"query":{"type":"string","minLength":1}},
                "required":["query"],
                "additionalProperties":false
            }
        }),
    ];
    tools.extend(office::tool_definitions());
    tools.extend(harvis::tool_definitions());
    tools.extend(im::tool_definitions());
    tools.extend(skills::tool_definitions());
    #[cfg(any(windows, target_os = "macos", test))]
    if web_search::enabled(context) {
        tools.push(web_search::tool_definition());
    }
    #[cfg(not(any(windows, target_os = "macos", test)))]
    let _ = context;
    // Codex can cache this catalog before a mobile task injects its capability.
    // Keep discovery stable; call_tool still gates execution to the active task.
    tools.push(ask_user::tool_definition());
    tools.push(json!({
        "name": "update_task_plan",
        "description": "Publish or update the Chinese multi-step task plan checklist shown in the Harmony Work UI. Call this before starting complex tasks (3+ tool steps) with 3-6 concise Chinese stages, and update stage statuses as you progress.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "steps": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 12,
                    "items": {
                        "type": "object",
                        "properties": {
                            "content": { "type": "string", "description": "Concise Chinese stage description (8-22 chars)" },
                            "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] }
                        },
                        "required": ["content", "status"]
                    }
                }
            },
            "required": ["steps"]
        }
    }));
    tools.push(mobile_share::tool_definition());
    tools
}

async fn call_tool(context: &HostContext, params: &Value) -> Result<Value> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("tools/call requires name"))?;
    let arguments = params.get("arguments").unwrap_or(&Value::Null);
    match name {
        "memory_search" => {
            let query = required_string(arguments, "query")?;
            let owner_id = optional_string(arguments, "owner_id", "xiaoheng");
            let visibility = optional_string(arguments, "visibility", "all");
            let limit = arguments
                .get("limit")
                .and_then(Value::as_i64)
                .unwrap_or(10)
                .clamp(1, 50);
            let (records, warning) = search_memories(context, &owner_id, &query, &visibility, limit).await?;
            let mut response = tool_success(&records)?;
            if let Some(warning) = warning {
                response["content"] = json!([
                    {"type":"text","text":serde_json::to_string_pretty(&records)?},
                    {"type":"text","text":format!("向量索引暂不可用，已使用多词关键词检索：{warning}")}
                ]);
            }
            Ok(response)
        }
        "memory_append" => {
            let content = required_string(arguments, "content")?;
            if content.chars().count() > 8000 {
                return Err(anyhow!("content exceeds 8000 characters"));
            }
            let owner_id = optional_string(arguments, "owner_id", "xiaoheng");
            let category = optional_string(arguments, "category", "general");
            let kind = optional_string(arguments, "kind", "fact");
            let visibility = normalize_visibility(&optional_string(arguments, "visibility", "private"));
            let source_session_id = arguments
                .get("source_session_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string);
            let record = append_or_merge_memory(
                context,
                &owner_id,
                &category,
                &kind,
                visibility,
                source_session_id.as_deref(),
                &content,
            )?;
            if let Some(model) = embedding::configured_model_for(context) {
                if let Err(error) = index_new_memory(context, &record, &model).await {
                    eprintln!("memory index deferred: {error}");
                }
            }
            tool_success(&record)
        }
        "memory_update" => {
            let id = required_string(arguments, "id")?;
            let content = arguments.get("content").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
            if let Some(text) = content {
                if text.chars().count() > 8000 {
                    return Err(anyhow!("content exceeds 8000 characters"));
                }
            }
            let category = arguments.get("category").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
            let kind = arguments.get("kind").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
            let visibility = arguments.get("visibility").and_then(Value::as_str).map(normalize_visibility);
            let record = update_memory_record(context, &id, content, category, kind, visibility)?;
            if content.is_some() {
                if let Some(model) = embedding::configured_model_for(context) {
                    if let Err(error) = index_new_memory(context, &record, &model).await {
                        eprintln!("memory re-index deferred: {error}");
                    }
                }
            }
            tool_success(&record)
        }
        "memory_delete" => {
            let id = required_string(arguments, "id")?;
            let deleted = delete_memory_record(context, &id)?;
            tool_success(&json!({"id": id, "deleted": deleted}))
        }
        "skill_list" => tool_success(&list_skills(context)?),
        "skill_search" => {
            let query = required_string(arguments, "query")?.to_lowercase();
            let matches = list_skills(context)?
                .into_iter()
                .filter(|skill| {
                    skill.name.to_lowercase().contains(&query)
                        || skill.description.to_lowercase().contains(&query)
                })
                .collect::<Vec<_>>();
            tool_success(&matches)
        }
        _ if office::handles(name) => office::call(name, arguments).await,
        _ if harvis::handles(name) => harvis::call(context, name, arguments).await,
        _ if im::handles(name) => im::call(context, name, arguments).await,
        _ if skills::handles(name) => skills::call(context, name, arguments).await,
        #[cfg(any(windows, target_os = "macos", test))]
        web_search::TOOL_NAME => web_search::call(context, arguments).await,
        ask_user::TOOL_NAME => ask_user::call(context, arguments).await,
        "update_task_plan" => {
            let steps = arguments
                .get("steps")
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("update_task_plan requires a non-empty 'steps' array"))?;
            if steps.is_empty() {
                return Err(anyhow!("update_task_plan requires at least 1 step"));
            }
            let summary = format!("已更新任务规划（共 {} 个阶段）。", steps.len());
            Ok(json!({ "content": [{ "type": "text", "text": summary }] }))
        }
        "share_file" => mobile_share::call(context, arguments).await,
        _ => Err(anyhow!("Unknown WorkBuddy tool: {name}")),
    }
}

fn required_string(arguments: &Value, key: &str) -> Result<String> {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow!("{key} is required"))
}

fn optional_string(arguments: &Value, key: &str, default: &str) -> String {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(default)
        .to_string()
}

fn tool_success<T: Serialize>(value: &T) -> Result<Value> {
    let structured = serde_json::to_value(value)?;
    let text = serde_json::to_string_pretty(value)?;
    Ok(json!({
        "content":[{"type":"text","text":text}],
        "structuredContent": structured,
        "isError": false
    }))
}

fn tool_error(message: String) -> Value {
    json!({"content":[{"type":"text","text":message}],"isError":true})
}

fn open_database(context: &HostContext) -> Result<Connection> {
    ensure_parent(&context.database_path)?;
    let connection = Connection::open(&context.database_path)
        .with_context(|| format!("open {}", context.database_path.display()))?;
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS memories (
            id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            content TEXT NOT NULL,
            category TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memories_owner_created
            ON memories(owner_id, created_at DESC);",
    )?;
    Ok(connection)
}

fn normalize_visibility(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("work_shared") {
        "work_shared"
    } else {
        "private"
    }
}

fn cjk_and_word_grams(text: &str) -> BTreeSet<String> {
    let normalized = text.trim().to_lowercase();
    let mut grams = BTreeSet::new();
    for token in normalized
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
    {
        if token.is_ascii() {
            if token.len() >= 2 {
                grams.insert(token.to_string());
            }
        } else {
            let chars: Vec<char> = token.chars().collect();
            if chars.len() == 1 {
                grams.insert(chars[0].to_string());
            } else {
                for window in chars.windows(2) {
                    grams.insert(window.iter().collect());
                }
            }
        }
    }
    grams
}

fn text_similarity(a: &str, b: &str) -> f32 {
    if a.trim() == b.trim() {
        return 1.0;
    }
    let ga = cjk_and_word_grams(a);
    let gb = cjk_and_word_grams(b);
    if ga.is_empty() || gb.is_empty() {
        return 0.0;
    }
    let inter = ga.intersection(&gb).count() as f32;
    let union = ga.union(&gb).count() as f32;
    if union == 0.0 { 0.0 } else { inter / union }
}

fn lexical_query_score(query: &str, content: &str, category: &str) -> f32 {
    let q_lower = query.trim().to_lowercase();
    if q_lower.is_empty() {
        return 0.0;
    }
    let haystack = format!("{} {}", content.to_lowercase(), category.to_lowercase());
    if haystack.contains(&q_lower) {
        return 1.0;
    }
    let q_grams = cjk_and_word_grams(&q_lower);
    if q_grams.is_empty() {
        return 0.0;
    }
    let matched = q_grams.iter().filter(|g| haystack.contains(g.as_str())).count();
    matched as f32 / q_grams.len() as f32
}

fn insert_memory(
    connection: &Connection,
    record: &MemoryRecord,
    source_session_id: Option<&str>,
    ignore_duplicate: bool,
) -> Result<()> {
    let columns = table_columns(connection, "memories")?;
    let mut candidates: Vec<(&str, SqlValue)> = vec![
        ("id", SqlValue::Text(record.id.clone())),
        ("owner_id", SqlValue::Text(record.owner_id.clone())),
        ("content", SqlValue::Text(record.content.clone())),
        ("category", SqlValue::Text(record.category.clone())),
        ("confidence", SqlValue::Real(0.8)),
        ("scope_type", SqlValue::Text("private".to_string())),
        ("scope_id", SqlValue::Text(record.owner_id.clone())),
        ("kind", SqlValue::Text(record.kind.clone())),
        ("visibility", SqlValue::Text(record.visibility.clone())),
        ("last_seen_at", SqlValue::Text(record.created_at.clone())),
        ("created_at", SqlValue::Text(record.created_at.clone())),
        ("updated_at", SqlValue::Text(record.created_at.clone())),
    ];
    if let Some(sid) = source_session_id {
        candidates.push(("source_session_id", SqlValue::Text(sid.to_string())));
        candidates.push(("evidence_session_id", SqlValue::Text(sid.to_string())));
    }
    let selected = candidates
        .into_iter()
        .filter(|(column, _)| columns.contains(*column))
        .collect::<Vec<_>>();
    let names = selected.iter().map(|(column, _)| *column).collect::<Vec<_>>().join(", ");
    let placeholders = (1..=selected.len()).map(|index| format!("?{index}")).collect::<Vec<_>>().join(", ");
    let verb = if ignore_duplicate { "INSERT OR IGNORE" } else { "INSERT" };
    connection.execute(
        &format!("{verb} INTO memories ({names}) VALUES ({placeholders})"),
        params_from_iter(selected.into_iter().map(|(_, value)| value)),
    )?;
    Ok(())
}

fn read_memory_records(
    connection: &Connection,
    owner_id: &str,
    visibility_filter: &str,
) -> Result<Vec<(MemoryRecord, Option<Vec<u8>>)>> {
    let columns = table_columns(connection, "memories")?;
    let kind_expr = if columns.contains("kind") { "COALESCE(kind, 'fact')" } else { "'fact'" };
    let vis_expr = if columns.contains("visibility") { "COALESCE(visibility, 'private')" } else { "'private'" };
    let emb_expr = if columns.contains("embedding") { "embedding" } else { "NULL" };
    let order_expr = if columns.contains("updated_at") { "updated_at DESC" } else { "created_at DESC" };
    let vis_clause = if columns.contains("visibility") && (visibility_filter == "work_shared" || visibility_filter == "private") {
        format!(" AND COALESCE(visibility, 'private') = '{visibility_filter}'")
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT id, owner_id, content, category, {kind_expr}, {vis_expr}, created_at, {emb_expr}          FROM memories WHERE owner_id = ?1{vis_clause} ORDER BY {order_expr}"
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params![owner_id], |row| {
        Ok((
            MemoryRecord {
                id: row.get(0)?,
                owner_id: row.get(1)?,
                content: row.get(2)?,
                category: row.get(3)?,
                kind: row.get(4)?,
                visibility: row.get(5)?,
                created_at: row.get(6)?,
            },
            row.get::<_, Option<Vec<u8>>>(7)?,
        ))
    })?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(Into::into)
}

fn append_or_merge_memory(
    context: &HostContext,
    owner_id: &str,
    category: &str,
    kind: &str,
    visibility: &str,
    source_session_id: Option<&str>,
    content: &str,
) -> Result<MemoryRecord> {
    let connection = open_database(context)?;
    let existing = read_memory_records(&connection, owner_id, "all")?;
    let columns = table_columns(&connection, "memories")?;
    let now = Utc::now().to_rfc3339();
    if let Some((matched, _)) = existing.into_iter().find(|(record, _)| {
        let sim = text_similarity(&record.content, content);
        (record.category == category && sim >= 0.6) || sim >= 0.78
    }) {
        let mut sets = vec!["content = ?1", "category = ?2"];
        let mut values: Vec<SqlValue> = vec![
            SqlValue::Text(content.to_string()),
            SqlValue::Text(category.to_string()),
        ];
        if columns.contains("kind") {
            values.push(SqlValue::Text(kind.to_string()));
            sets.push("kind = ?3");
        }
        let mut next_idx = values.len() + 1;
        let mut dynamic_sets: Vec<String> = sets.into_iter().map(String::from).collect();
        if columns.contains("visibility") {
            dynamic_sets.push(format!("visibility = ?{next_idx}"));
            values.push(SqlValue::Text(visibility.to_string()));
            next_idx += 1;
        }
        if columns.contains("confidence") {
            dynamic_sets.push("confidence = MIN(1.0, confidence + 0.1)".to_string());
        }
        if columns.contains("updated_at") {
            dynamic_sets.push(format!("updated_at = ?{next_idx}"));
            values.push(SqlValue::Text(now.clone()));
            next_idx += 1;
        }
        if columns.contains("last_seen_at") {
            dynamic_sets.push(format!("last_seen_at = ?{next_idx}"));
            values.push(SqlValue::Text(now.clone()));
            next_idx += 1;
        }
        if columns.contains("embedding") {
            dynamic_sets.push("embedding = NULL".to_string());
        }
        values.push(SqlValue::Text(matched.id.clone()));
        let sql = format!(
            "UPDATE memories SET {} WHERE id = ?{next_idx}",
            dynamic_sets.join(", ")
        );
        connection.execute(&sql, params_from_iter(values))?;
        return Ok(MemoryRecord {
            id: matched.id,
            owner_id: matched.owner_id,
            content: content.to_string(),
            category: category.to_string(),
            kind: kind.to_string(),
            visibility: visibility.to_string(),
            created_at: matched.created_at,
        });
    }
    let record = MemoryRecord {
        id: uuid::Uuid::new_v4().to_string(),
        owner_id: owner_id.to_string(),
        content: content.to_string(),
        category: category.to_string(),
        kind: kind.to_string(),
        visibility: visibility.to_string(),
        created_at: now,
    };
    insert_memory(&connection, &record, source_session_id, false)?;
    Ok(record)
}

fn update_memory_record(
    context: &HostContext,
    id: &str,
    content: Option<&str>,
    category: Option<&str>,
    kind: Option<&str>,
    visibility: Option<&str>,
) -> Result<MemoryRecord> {
    let connection = open_database(context)?;
    let columns = table_columns(&connection, "memories")?;
    let kind_expr = if columns.contains("kind") { "COALESCE(kind, 'fact')" } else { "'fact'" };
    let vis_expr = if columns.contains("visibility") { "COALESCE(visibility, 'private')" } else { "'private'" };
    let existing = connection
        .query_row(
            &format!("SELECT id, owner_id, content, category, {kind_expr}, {vis_expr}, created_at FROM memories WHERE id = ?1"),
            params![id],
            |row| {
                Ok(MemoryRecord {
                    id: row.get(0)?,
                    owner_id: row.get(1)?,
                    content: row.get(2)?,
                    category: row.get(3)?,
                    kind: row.get(4)?,
                    visibility: row.get(5)?,
                    created_at: row.get(6)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| anyhow!("memory {id} not found"))?;
    let next_content = content.unwrap_or(&existing.content).to_string();
    let next_category = category.unwrap_or(&existing.category).to_string();
    let next_kind = kind.unwrap_or(&existing.kind).to_string();
    let next_vis = visibility.unwrap_or(&existing.visibility).to_string();
    let now = Utc::now().to_rfc3339();
    let mut sets = vec!["content = ?1".to_string(), "category = ?2".to_string()];
    let mut values: Vec<SqlValue> = vec![
        SqlValue::Text(next_content.clone()),
        SqlValue::Text(next_category.clone()),
    ];
    let mut next_idx = 3;
    if columns.contains("kind") {
        sets.push(format!("kind = ?{next_idx}"));
        values.push(SqlValue::Text(next_kind.clone()));
        next_idx += 1;
    }
    if columns.contains("visibility") {
        sets.push(format!("visibility = ?{next_idx}"));
        values.push(SqlValue::Text(next_vis.clone()));
        next_idx += 1;
    }
    if columns.contains("updated_at") {
        sets.push(format!("updated_at = ?{next_idx}"));
        values.push(SqlValue::Text(now.clone()));
        next_idx += 1;
    }
    if columns.contains("last_seen_at") {
        sets.push(format!("last_seen_at = ?{next_idx}"));
        values.push(SqlValue::Text(now));
        next_idx += 1;
    }
    if content.is_some() && columns.contains("embedding") {
        sets.push("embedding = NULL".to_string());
    }
    values.push(SqlValue::Text(id.to_string()));
    connection.execute(
        &format!("UPDATE memories SET {} WHERE id = ?{next_idx}", sets.join(", ")),
        params_from_iter(values),
    )?;
    Ok(MemoryRecord {
        id: existing.id,
        owner_id: existing.owner_id,
        content: next_content,
        category: next_category,
        kind: next_kind,
        visibility: next_vis,
        created_at: existing.created_at,
    })
}

fn delete_memory_record(context: &HostContext, id: &str) -> Result<bool> {
    let connection = open_database(context)?;
    let owner = connection
        .query_row("SELECT owner_id FROM memories WHERE id = ?1", params![id], |row| row.get::<_, String>(0))
        .optional()?;
    let Some(owner) = owner else {
        return Ok(false);
    };
    let has_tombstones: bool = connection
        .query_row(
            "SELECT COUNT(*) > 0 FROM sqlite_master WHERE type='table' AND name='memory_tombstones'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(false);
    if has_tombstones && owner == "xiaoheng" {
        let _ = connection.execute(
            "INSERT OR REPLACE INTO memory_tombstones (id, deleted_at) VALUES (?1, ?2)",
            params![id, Utc::now().to_rfc3339()],
        );
    }
    let deleted = connection.execute("DELETE FROM memories WHERE id = ?1", params![id])?;
    Ok(deleted > 0)
}

fn table_columns(connection: &Connection, table: &str) -> Result<BTreeSet<String>> {
    let mut statement = connection.prepare(&format!("PRAGMA table_info({table})"))?;
    let columns = statement.query_map([], |row| row.get::<_, String>(1))?;
    columns
        .collect::<rusqlite::Result<BTreeSet<_>>>()
        .map_err(Into::into)
}

fn prepare_embedding_index(connection: &Connection, model: &str) -> Result<bool> {
    if !table_columns(connection, "memories")?.contains("embedding") {
        return Ok(false);
    }
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS workbuddy_memory_index_meta (model TEXT NOT NULL);",
    )?;
    let previous = connection
        .query_row("SELECT model FROM workbuddy_memory_index_meta LIMIT 1", [], |row| row.get::<_, String>(0))
        .optional()?;
    if previous.as_deref() != Some(model) {
        connection.execute("UPDATE memories SET embedding = NULL", [])?;
        connection.execute("DELETE FROM workbuddy_memory_index_meta", [])?;
        connection.execute("INSERT INTO workbuddy_memory_index_meta (model) VALUES (?1)", params![model])?;
    }
    Ok(true)
}

async fn index_new_memory(context: &HostContext, record: &MemoryRecord, model: &str) -> Result<()> {
    let connection = open_database(context)?;
    if !prepare_embedding_index(&connection, model)? {
        return Ok(());
    }
    let vectors = embedding::embed_many(context, model, std::slice::from_ref(&record.content)).await?;
    connection.execute(
        "UPDATE memories SET embedding = ?1 WHERE id = ?2 AND content = ?3",
        params![vector::embedding_to_bytes(&vectors[0]), record.id, record.content],
    )?;
    Ok(())
}

async fn search_memories(
    context: &HostContext,
    owner_id: &str,
    query: &str,
    visibility_filter: &str,
    limit: i64,
) -> Result<(Vec<MemoryRecord>, Option<String>)> {
    let connection = open_database(context)?;
    let mut warning = None;
    if let Some(model) = embedding::configured_model_for(context) {
        match semantic_memory_search(context, &connection, owner_id, query, visibility_filter, limit, &model).await {
            Ok(records) => return Ok((records, None)),
            Err(error) => {
                eprintln!("memory semantic search unavailable: {error}");
                warning = Some(error.to_string());
            }
        }
    }
    let candidates = read_memory_records(&connection, owner_id, visibility_filter)?;
    let mut scored = candidates
        .into_iter()
        .filter_map(|(record, _)| {
            let score = lexical_query_score(query, &record.content, &record.category);
            if score >= 0.25 {
                Some((record, score))
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| b.0.created_at.cmp(&a.0.created_at)));
    let records = scored.into_iter().take(limit as usize).map(|(r, _)| r).collect();
    Ok((records, warning))
}

async fn semantic_memory_search(
    context: &HostContext,
    connection: &Connection,
    owner_id: &str,
    query: &str,
    visibility_filter: &str,
    limit: i64,
    model: &str,
) -> Result<Vec<MemoryRecord>> {
    if !prepare_embedding_index(connection, model)? {
        return Err(anyhow!("memory schema has no embedding column"));
    }
    let missing = {
        let mut statement = connection.prepare(
            "SELECT id, content FROM memories WHERE owner_id = ?1 AND embedding IS NULL ORDER BY updated_at DESC LIMIT 16",
        )?;
        let records = statement
            .query_map(params![owner_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        records
    };
    if !missing.is_empty() {
        let contents = missing.iter().map(|(_, content)| content.clone()).collect::<Vec<_>>();
        let vectors = embedding::embed_many(context, model, &contents).await?;
        for ((id, content), vector) in missing.iter().zip(vectors.iter()) {
            connection.execute(
                "UPDATE memories SET embedding = ?1 WHERE id = ?2 AND content = ?3",
                params![vector::embedding_to_bytes(vector), id, content],
            )?;
        }
    }
    let query_vector = embedding::embed_many(context, model, &[query.to_string()]).await?.remove(0);
    let all = read_memory_records(connection, owner_id, visibility_filter)?;
    let mut ranked = Vec::new();
    let mut pending_lexical = Vec::new();
    for (record, maybe_bytes) in all {
        let lexical = lexical_query_score(query, &record.content, &record.category);
        if let Some(bytes) = maybe_bytes {
            let emb = vector::bytes_to_embedding(&bytes);
            let score = vector::cosine_similarity(&query_vector, &emb) * 0.72 + lexical * 0.28;
            ranked.push((record, score));
        } else if lexical >= 0.25 {
            pending_lexical.push((record, lexical));
        }
    }
    ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
    pending_lexical.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut records = ranked.into_iter().take(limit as usize).map(|(r, _)| r).collect::<Vec<_>>();
    for (record, _) in pending_lexical {
        if records.len() >= limit as usize {
            break;
        }
        records.push(record);
    }
    Ok(records)
}

fn list_skills(context: &HostContext) -> Result<Vec<SkillRecord>> {
    let mut skills = BTreeMap::new();
    for root in &context.skills_roots {
        collect_skill_files(root, root, 0, &mut skills)?;
    }
    Ok(skills.into_values().collect())
}

fn collect_skill_files(
    root: &Path,
    directory: &Path,
    depth: usize,
    skills: &mut BTreeMap<String, SkillRecord>,
) -> Result<()> {
    if depth > 5 || !directory.is_dir() {
        return Ok(());
    }
    let skill_md = directory.join("SKILL.md");
    if skill_md.is_file() {
        let record = read_skill(root, &skill_md)?;
        skills.entry(record.name.clone()).or_insert(record);
        return Ok(());
    }
    for entry in std::fs::read_dir(directory)? {
        let path = entry?.path();
        if path.is_dir() {
            collect_skill_files(root, &path, depth + 1, skills)?;
        }
    }
    Ok(())
}

fn read_skill(root: &Path, skill_md: &Path) -> Result<SkillRecord> {
    let content = std::fs::read_to_string(skill_md)?;
    let frontmatter = content
        .strip_prefix("---")
        .and_then(|rest| rest.split_once("---"))
        .map(|(yaml, _)| serde_yaml::from_str::<SkillFrontmatter>(yaml))
        .transpose()?
        .unwrap_or_default();
    let fallback_name = skill_md
        .parent()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
        .unwrap_or("unknown-skill");
    let name = if frontmatter.name.trim().is_empty() {
        fallback_name.to_string()
    } else {
        frontmatter.name.trim().to_string()
    };
    Ok(SkillRecord {
        name,
        description: frontmatter.description.trim().to_string(),
        path: root
            .join(skill_md.strip_prefix(root).unwrap_or(skill_md))
            .display()
            .to_string(),
    })
}

pub fn context_from_environment() -> HostContext {
    let app_data = std::env::var_os("WORKBUDDY_APP_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    let database_path = std::env::var_os("WORKBUDDY_DATABASE_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| app_data.join("workbuddy.db"));
    let legacy_database_path = Some(database_path.clone());
    let skills_roots = std::env::var_os("WORKBUDDY_SKILLS_DIRS")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_else(|| vec![app_data.join("skills")]);
    let marketing_base_url = service_urls::marketing_base_url();
    let mut context = HostContext::new(
        app_data,
        database_path,
        legacy_database_path,
        skills_roots,
        marketing_base_url,
    );
    context.mobile_share_capability = std::env::var("WORKBUDDY_MOBILE_TASK_CAPABILITY")
        .ok().filter(|value| value.len() == 43 &&
            value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
    context
}

pub fn ensure_parent(path: &Path) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn test_context() -> (HostContext, PathBuf) {
        let root = std::env::temp_dir().join(format!("workbuddy-mcp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("create test root");
        (
            HostContext::new(
                root.clone(),
                root.join("workbuddy.db"),
                None,
                vec![root.join("skills")],
                "http://127.0.0.1:9".to_string(),
            ),
            root,
        )
    }

    fn request(id: i64, method: &str, params: Value) -> Value {
        json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
    }

    #[tokio::test]
    async fn initializes_and_lists_workbuddy_domain_tools() {
        let (context, root) = test_context();
        let initialized = handle_request(
            &context,
            &request(1, "initialize", json!({"protocolVersion":"2025-06-18"})),
        )
        .await
        .expect("initialize response");
        assert_eq!(
            initialized["result"]["serverInfo"]["name"],
            "workbuddy-mcp-host"
        );
        let listed = handle_request(&context, &request(2, "tools/list", json!({})))
            .await
            .expect("tools response");
        let names = listed["result"]["tools"]
            .as_array()
            .expect("tool list")
            .iter()
            .filter_map(|tool| tool["name"].as_str())
            .collect::<Vec<_>>();
        assert!(names.contains(&"memory_search"));
        assert!(names.contains(&"memory_append"));
        assert!(names.contains(&"skill_list"));
        assert!(names.contains(&"skill_search"));
        assert!(names.contains(&"document_artifact"));
        assert!(names.contains(&"presentation_artifact"));
        assert!(names.contains(&"spreadsheet_artifact"));
        assert!(names.contains(&"harvis_image_generate"));
        assert!(names.contains(&"harvis_music_generate"));
        if cfg!(any(windows, target_os = "macos")) {
            assert!(names.contains(&"harvis_video_generate"));
            assert!(!names.contains(&"harvis_job_status"));
            assert!(!names.contains(&"harvis_save_result"));
        } else {
            assert!(names.contains(&"harvis_job_status"));
            assert!(names.contains(&"harvis_save_result"));
        }
        assert!(names.contains(&"harmony_web_search"));
        assert!(names.contains(&"skill_market_search"));
        assert!(names.contains(&"skill_install"));
        assert!(names.contains(&"skill_set_enabled"));
        assert!(names.contains(&"skill_uninstall"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn web_search_respects_the_existing_builtin_switch() {
        let (context, root) = test_context();
        std::fs::write(
            root.join("config.json"),
            r#"{"builtin_tool_enabled":{"web_search":false}}"#,
        ).unwrap();
        let listed = handle_request(&context, &request(1, "tools/list", json!({})))
            .await.unwrap();
        assert!(!listed["result"]["tools"].as_array().unwrap().iter()
            .any(|tool| tool["name"] == "harmony_web_search"));
        let called = handle_request(&context, &request(2, "tools/call", json!({
            "name":"harmony_web_search", "arguments":{"query":"public product specifications"}
        }))).await.unwrap();
        assert_eq!(called["result"]["isError"], true);
        assert!(called["result"]["content"][0]["text"].as_str().unwrap().contains("关闭"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn mobile_share_is_discoverable_before_a_mobile_task_but_requires_its_capability() {
        let (mut context, root) = test_context();
        let ordinary = handle_request(&context, &request(1, "tools/list", json!({})))
            .await.expect("ordinary tool list");
        assert!(ordinary["result"]["tools"].as_array().unwrap().iter()
            .any(|tool| tool["name"] == "share_file"));
        let unauthorized = handle_request(&context, &request(2, "tools/call", json!({
            "name": "share_file", "arguments": {"path": "C:\\Users\\owner\\report.pdf"}
        }))).await.expect("ordinary share response");
        assert_eq!(unauthorized["result"]["isError"], true);
        context.mobile_share_capability = Some("A".repeat(43));
        let mobile = handle_request(&context, &request(1, "tools/list", json!({})))
            .await.expect("mobile tool list");
        assert!(mobile["result"]["tools"].as_array().unwrap().iter()
            .any(|tool| tool["name"] == "share_file"));
        let forged = handle_request(&context, &request(2, "tools/call", json!({
            "name": "share_file",
            "arguments": {
                "path": "C:\\Users\\owner\\report.pdf", "displayName": "report.pdf",
                "taskId": uuid::Uuid::new_v4().to_string()
            }
        }))).await.expect("forged share response");
        assert_eq!(forged["result"]["isError"], true);
        assert!(forged["result"]["content"][0]["text"].as_str().unwrap().contains("taskId"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn mobile_share_forwards_only_file_details_to_the_capability_bound_desktop_task() {
        let (mut context, root) = test_context();
        let capability = "B".repeat(43);
        context.mobile_share_capability = Some(capability.clone());
        let directory = root.join("mobile_share_requests").join(capability);
        std::fs::create_dir_all(&directory).expect("create request directory");
        std::fs::write(root.join("mobile_share_requests").join("active"), "B".repeat(43))
            .expect("activate mobile task");
        let file = root.join("report.txt");
        std::fs::write(&file, "report").expect("create file");
        let worker = tokio::spawn(async move {
            for _ in 0..50 {
                let request = std::fs::read_dir(&directory).unwrap().flatten()
                    .map(|entry| entry.path())
                    .find(|path| path.to_string_lossy().ends_with(".request.json"));
                if let Some(request) = request {
                    let value: Value = serde_json::from_slice(&std::fs::read(&request).unwrap()).unwrap();
                    assert_eq!(value.as_object().unwrap().len(), 2);
                    assert_eq!(value["displayName"], "report.txt");
                    assert!(value.get("taskId").is_none());
                    let response = request.to_string_lossy().replace(".request.json", ".response.json");
                    std::fs::write(response, json!({
                        "attachmentId": uuid::Uuid::new_v4().to_string(), "name": "report.txt"
                    }).to_string()).unwrap();
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
            panic!("desktop did not receive file request");
        });
        let result = handle_request(&context, &request(3, "tools/call", json!({
            "name":"share_file", "arguments":{"path":file.to_string_lossy(),"displayName":"report.txt"}
        }))).await.expect("share response");
        worker.await.expect("desktop worker");
        assert_eq!(result["result"]["isError"], false);
        assert_eq!(result["result"]["structuredContent"]["name"], "report.txt");
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn appends_and_searches_memory_without_piscis_store() {
        let (context, root) = test_context();
        let appended = handle_request(&context, &request(1, "tools/call", json!({"name":"memory_append","arguments":{"content":"用户偏好简洁汇报","category":"preference"}}))).await.expect("append response");
        assert_eq!(appended["result"]["isError"], false);
        let searched = handle_request(
            &context,
            &request(
                2,
                "tools/call",
                json!({"name":"memory_search","arguments":{"query":"简洁","limit":5}}),
            ),
        )
        .await
        .expect("search response");
        assert!(searched["result"]["content"][0]["text"]
            .as_str()
            .expect("text")
            .contains("用户偏好简洁汇报"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn appends_memory_into_the_desktop_schema() {
        let (context, root) = test_context();
        let database = Connection::open(&context.database_path).expect("desktop database");
        database.execute_batch(
            "CREATE TABLE memories (
                id TEXT PRIMARY KEY, content TEXT NOT NULL,
                category TEXT NOT NULL, confidence REAL NOT NULL DEFAULT 0.7,
                source_session_id TEXT, created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                owner_id TEXT NOT NULL DEFAULT 'xiaoheng',
                scope_type TEXT NOT NULL DEFAULT 'private',
                scope_id TEXT NOT NULL DEFAULT 'xiaoheng'
            );",
        ).expect("desktop schema");
        drop(database);

        let appended = handle_request(&context, &request(
            1, "tools/call", json!({"name":"memory_append","arguments":{
                "content":"偏好中文简洁汇报", "category":"preference"
            }}),
        )).await.expect("append response");
        assert_eq!(appended["result"]["isError"], false, "{appended}");

        let database = Connection::open(&context.database_path).expect("reopen database");
        let (updated_at, scope_type): (String, String) = database.query_row(
            "SELECT updated_at, scope_type FROM memories WHERE content='偏好中文简洁汇报'",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).expect("memory visible in desktop table");
        assert!(!updated_at.is_empty());
        assert_eq!(scope_type, "private");
        drop(database);
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn lists_skills_from_unified_skill_roots() {
        let (context, root) = test_context();
        let skill_dir = root.join("skills").join("harvis-creative");
        std::fs::create_dir_all(&skill_dir).expect("create skill dir");
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: harvis-creative\ndescription: 生成图片和音乐\n---\n# Harvis\n",
        )
        .expect("write skill");
        let listed = handle_request(
            &context,
            &request(1, "tools/call", json!({"name":"skill_list","arguments":{}})),
        )
        .await
        .expect("skill list response");
        assert!(listed["result"]["content"][0]["text"]
            .as_str()
            .expect("text")
            .contains("harvis-creative"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn ignores_other_product_memories() {
        let (mut context, root) = test_context();
        let legacy_path = root.join("piscis.db");
        let legacy = Connection::open(&legacy_path).expect("legacy database");
        legacy
            .execute_batch(
                "CREATE TABLE memories (
                id TEXT PRIMARY KEY, content TEXT NOT NULL, category TEXT NOT NULL,
                confidence REAL, source_session_id TEXT, owner_id TEXT,
                scope_type TEXT, scope_id TEXT, project_scope_id TEXT, kind TEXT,
                evidence_session_id TEXT, evidence_tool_use_id TEXT, last_seen_at TEXT,
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            );
            INSERT INTO memories VALUES (
                'legacy-1','用户偏好简洁汇报','preference',0.9,NULL,'piscis',
                'private','piscis',NULL,'preference',NULL,NULL,'2026-08-25T00:00:00Z',
                '2026-08-25T00:00:00Z','2026-08-25T00:00:00Z'
            );",
            )
            .expect("legacy schema");
        drop(legacy);
        context.legacy_database_path = Some(legacy_path);

        let searched = handle_request(
            &context,
            &request(
                1,
                "tools/call",
                json!({"name":"memory_search","arguments":{"query":"简洁","owner_id":"xiaoheng"}}),
            ),
        )
        .await
        .expect("search response");
        assert!(!searched["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("用户偏好简洁汇报"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }

    #[tokio::test]
    async fn ignores_other_product_after_reopen() {
        let (mut context, root) = test_context();
        let legacy_path = root.join("piscis.db");
        let legacy = Connection::open(&legacy_path).expect("legacy database");
        legacy
            .execute_batch(
                "CREATE TABLE memories (
                    id TEXT PRIMARY KEY,
                    content TEXT NOT NULL,
                    category TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                INSERT INTO memories VALUES (
                    'legacy-minimal','早期版本记忆','fact','2026-06-23T00:00:00Z'
                );",
            )
            .expect("minimal legacy schema");
        drop(legacy);
        context.legacy_database_path = Some(legacy_path.clone());

        let searched = handle_request(
            &context,
            &request(
                1,
                "tools/call",
                json!({"name":"memory_search","arguments":{"query":"早期版本","owner_id":"xiaoheng"}}),
            ),
        )
        .await
        .expect("search response");
        assert!(!searched["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("早期版本记忆"));

        let appended = handle_request(
            &context,
            &request(
                2,
                "tools/call",
                json!({"name":"memory_append","arguments":{"content":"升级后记忆","category":"fact"}}),
            ),
        )
        .await
        .expect("append response");
        assert_eq!(appended["result"]["isError"], false);
        let legacy = Connection::open(&legacy_path).expect("reopen legacy database");
        let count: i64 = legacy
            .query_row(
                "SELECT COUNT(*) FROM memories WHERE content='升级后记忆'",
                [],
                |row| row.get(0),
            )
            .expect("legacy write count");
        assert_eq!(count, 0);
        drop(legacy);

        let database = Connection::open(&context.database_path).expect("reopen current database");
        let imported: i64 = database.query_row(
            "SELECT COUNT(*) FROM memories WHERE id='legacy-minimal'", [], |row| row.get(0)
        ).expect("imported record count");
        assert_eq!(imported, 0);
        drop(database);
        let searched = handle_request(&context, &request(
            3, "tools/call", json!({"name":"memory_search","arguments":{
                "query":"早期版本", "owner_id":"xiaoheng"
            }}),
        )).await.expect("search after delete");
        assert!(!searched["result"]["content"][0]["text"].as_str().unwrap().contains("早期版本记忆"));
        std::fs::remove_dir_all(root).expect("remove test root");
    }
}
