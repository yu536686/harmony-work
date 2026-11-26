use crate::codex_runtime::protocol::{RpcNotification, RpcRequest};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkBuddyPlanItem {
    pub id: String,
    pub content: String,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WorkBuddyEvent {
    RunStatus {
        iteration: u32,
        phase: String,
        detail: String,
    },
    TextSegmentStart {
        iteration: u32,
    },
    TextDelta {
        delta: String,
    },
    ReasoningSummaryStart {
        id: String,
        summary_index: u32,
    },
    ReasoningSummaryDelta {
        id: String,
        summary_index: u32,
        delta: String,
    },
    ToolStart {
        id: String,
        name: String,
        input: Value,
    },
    ToolOutputDelta {
        id: String,
        delta: String,
    },
    ToolEnd {
        id: String,
        name: String,
        result: String,
        is_error: bool,
    },
    PermissionRequest {
        request_id: String,
        tool_name: String,
        tool_input: Value,
        description: String,
        allow_for_session: bool,
    },
    PermissionResolved {
        request_id: String,
    },
    UserInputRequest {
        request_id: String,
        questions: Value,
    },
    UserInputResolved {
        request_id: String,
    },
    TurnSteered {
        content: String,
    },
    ContextUsage {
        estimated_input_tokens: u32,
        total_input_budget: u32,
        trigger_threshold: u32,
        cumulative_input_tokens: u32,
        cumulative_output_tokens: u32,
        rolling_summary_version: u32,
        auto_compact_threshold: u32,
    },
    Done {
        total_input_tokens: u32,
        total_output_tokens: u32,
    },
    Cancelled,
    Error {
        message: String,
    },
    PlanUpdate {
        items: Vec<WorkBuddyPlanItem>,
    },
}

#[derive(Debug, Clone, Copy, Default)]
struct UsageSnapshot {
    input: u32,
    output: u32,
    context_window: u32,
}

#[derive(Debug, Default)]
pub struct CodexEventAdapter {
    iterations: HashMap<String, u32>,
    usage: HashMap<String, UsageSnapshot>,
}

impl CodexEventAdapter {
    pub fn adapt_notification(&mut self, notification: &RpcNotification) -> Vec<WorkBuddyEvent> {
        match notification.method.as_str() {
            "turn/started" => self.turn_started(&notification.params),
            "item/agentMessage/delta" => notification
                .params
                .get("delta")
                .and_then(Value::as_str)
                .map(|delta| {
                    vec![WorkBuddyEvent::TextDelta {
                        delta: delta.into(),
                    }]
                })
                .unwrap_or_default(),
            "item/reasoning/summaryPartAdded" => {
                let Some(id) = string_field(&notification.params, "itemId") else {
                    return Vec::new();
                };
                vec![WorkBuddyEvent::ReasoningSummaryStart {
                    id: id.to_string(),
                    summary_index: u32_field(&notification.params, "summaryIndex"),
                }]
            }
            "item/reasoning/summaryTextDelta" => {
                let Some(id) = string_field(&notification.params, "itemId") else {
                    return Vec::new();
                };
                let Some(delta) = string_field(&notification.params, "delta") else {
                    return Vec::new();
                };
                vec![WorkBuddyEvent::ReasoningSummaryDelta {
                    id: id.to_string(),
                    summary_index: u32_field(&notification.params, "summaryIndex"),
                    delta: sanitize_text(delta),
                }]
            }
            // Codex raw reasoning is private model state. Harmony Work only exposes
            // the public summary stream above.
            "item/reasoning/textDelta" => Vec::new(),
            "item/commandExecution/outputDelta" => {
                let Some(id) = string_field(&notification.params, "itemId") else {
                    return Vec::new();
                };
                let Some(delta) = string_field(&notification.params, "delta") else {
                    return Vec::new();
                };
                vec![WorkBuddyEvent::ToolOutputDelta {
                    id: id.to_string(),
                    delta: sanitize_text(delta),
                }]
            }
            "item/started" => self.item_started(&notification.params),
            "item/completed" => self.item_completed(&notification.params),
            "turn/plan/updated" => self.plan_updated(&notification.params),
            "thread/tokenUsage/updated" => self.token_usage_updated(&notification.params),
            "turn/completed" => self.turn_completed(&notification.params),
            "serverRequest/resolved" => notification
                .params
                .get("requestId")
                .map(|id| {
                    vec![WorkBuddyEvent::PermissionResolved {
                        request_id: value_id(id),
                    }]
                })
                .unwrap_or_default(),
            _ => Vec::new(),
        }
    }

    pub fn adapt_request(&self, request: &RpcRequest) -> Option<WorkBuddyEvent> {
        if request.method == "item/tool/requestUserInput" {
            let questions = request
                .params
                .get("questions")
                .cloned()
                .unwrap_or_else(|| serde_json::json!([]));
            return Some(WorkBuddyEvent::UserInputRequest {
                request_id: value_id(&request.id),
                questions,
            });
        }
        let (tool_name, tool_input, description, allow_for_session) = if request.method
            == "mcpServer/elicitation/request"
        {
            let meta = request.params.get("_meta")?;
            if request.params.get("mode").and_then(Value::as_str) != Some("form")
                || meta.get("codex_approval_kind").and_then(Value::as_str) != Some("mcp_tool_call")
            {
                return None;
            }
            let server = request
                .params
                .get("serverName")
                .and_then(Value::as_str)
                .unwrap_or("mcp");
            let tool = meta
                .get("tool_name")
                .and_then(Value::as_str)
                .or_else(|| meta.get("tool_title").and_then(Value::as_str))
                .unwrap_or("tool");
            let persist = meta.get("persist");
            let allow_for_session = persist.and_then(Value::as_str) == Some("session")
                || persist
                    .and_then(Value::as_array)
                    .is_some_and(|items| items.iter().any(|item| item.as_str() == Some("session")));
            (
                format!("{server}/{tool}"),
                sanitize_value(meta.get("tool_params").unwrap_or(&Value::Null)),
                sanitize_text(
                    request
                        .params
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("允许调用 MCP 工具吗？"),
                ),
                allow_for_session,
            )
        } else {
            let name = match request.method.as_str() {
                "item/commandExecution/requestApproval" => "shell",
                "item/fileChange/requestApproval" => "apply_patch",
                _ => return None,
            };
            let description = sanitize_text(
                request
                    .params
                    .get("reason")
                    .and_then(Value::as_str)
                    .or_else(|| request.params.get("command").and_then(Value::as_str))
                    .unwrap_or("需要用户批准后继续执行"),
            );
            (
                name.to_string(),
                sanitize_value(&request.params),
                description,
                false,
            )
        };

        Some(WorkBuddyEvent::PermissionRequest {
            request_id: value_id(&request.id),
            tool_name,
            tool_input,
            description,
            allow_for_session,
        })
    }

    fn turn_started(&mut self, params: &Value) -> Vec<WorkBuddyEvent> {
        let thread_id = string_field(params, "threadId").unwrap_or("unknown");
        let iteration = self.iterations.entry(thread_id.to_string()).or_insert(0);
        *iteration = iteration.saturating_add(1);
        vec![
            WorkBuddyEvent::RunStatus {
                iteration: *iteration,
                phase: "thinking".to_string(),
                detail: "正在处理任务".to_string(),
            },
            WorkBuddyEvent::TextSegmentStart {
                iteration: *iteration,
            },
        ]
    }

    fn item_started(&self, params: &Value) -> Vec<WorkBuddyEvent> {
        let Some(item) = params.get("item") else {
            return Vec::new();
        };
        let Some((id, name)) = tool_identity(item) else {
            return Vec::new();
        };
        if name == "update_task_plan" {
            return extract_mcp_task_plan(item)
                .map(|items| vec![WorkBuddyEvent::PlanUpdate { items }])
                .unwrap_or_default();
        }
        vec![WorkBuddyEvent::ToolStart {
            id,
            name,
            input: sanitize_value(item),
        }]
    }

    fn item_completed(&self, params: &Value) -> Vec<WorkBuddyEvent> {
        let Some(item) = params.get("item") else {
            return Vec::new();
        };
        let Some((id, name)) = tool_identity(item) else {
            return Vec::new();
        };
        if name == "update_task_plan" {
            return extract_mcp_task_plan(item)
                .map(|items| vec![WorkBuddyEvent::PlanUpdate { items }])
                .unwrap_or_default();
        }
        let status_failed = matches!(
            item.get("status").and_then(Value::as_str),
            Some("failed" | "declined")
        );
        let exit_failed = item
            .get("exitCode")
            .and_then(Value::as_i64)
            .is_some_and(|code| code != 0);
        let result = item
            .get("aggregatedOutput")
            .and_then(Value::as_str)
            .map(sanitize_text)
            .unwrap_or_else(|| sanitize_text(&sanitize_value(item).to_string()));
        vec![WorkBuddyEvent::ToolEnd {
            id,
            name,
            result,
            is_error: status_failed || exit_failed,
        }]
    }

    fn plan_updated(&self, params: &Value) -> Vec<WorkBuddyEvent> {
        let items = params
            .get("plan")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .enumerate()
            .filter_map(|(index, step)| {
                let content = step.get("step")?.as_str()?.to_string();
                let status = match step
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("pending")
                {
                    "inProgress" => "in_progress",
                    "completed" => "completed",
                    _ => "pending",
                };
                Some(WorkBuddyPlanItem {
                    id: format!("step-{}", index + 1),
                    content,
                    status: status.to_string(),
                })
            })
            .collect();
        vec![WorkBuddyEvent::PlanUpdate { items }]
    }

    fn token_usage_updated(&mut self, params: &Value) -> Vec<WorkBuddyEvent> {
        let thread_id = string_field(params, "threadId").unwrap_or("unknown");
        let token_usage = params.get("tokenUsage").unwrap_or(&Value::Null);
        let total = token_usage.get("total").unwrap_or(&Value::Null);
        let last = token_usage.get("last").unwrap_or(&Value::Null);
        let snapshot = UsageSnapshot {
            input: u32_field(total, "inputTokens"),
            output: u32_field(total, "outputTokens"),
            context_window: u32_field(token_usage, "modelContextWindow"),
        };
        self.usage.insert(thread_id.to_string(), snapshot);
        vec![WorkBuddyEvent::ContextUsage {
            estimated_input_tokens: u32_field(last, "inputTokens"),
            total_input_budget: snapshot.context_window,
            trigger_threshold: snapshot.context_window.saturating_mul(3) / 5,
            cumulative_input_tokens: snapshot.input,
            cumulative_output_tokens: snapshot.output,
            rolling_summary_version: 0,
            auto_compact_threshold: 0,
        }]
    }

    fn turn_completed(&self, params: &Value) -> Vec<WorkBuddyEvent> {
        let thread_id = string_field(params, "threadId").unwrap_or("unknown");
        let iteration = self.iterations.get(thread_id).copied().unwrap_or(1);
        let turn = params.get("turn").unwrap_or(&Value::Null);
        match turn
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("failed")
        {
            "completed" => {
                let usage = self.usage.get(thread_id).copied().unwrap_or_default();
                vec![
                    WorkBuddyEvent::RunStatus {
                        iteration,
                        phase: "closing".to_string(),
                        detail: "任务已完成".to_string(),
                    },
                    WorkBuddyEvent::Done {
                        total_input_tokens: usage.input,
                        total_output_tokens: usage.output,
                    },
                ]
            }
            "interrupted" => vec![WorkBuddyEvent::Cancelled],
            _ => vec![WorkBuddyEvent::Error {
                message: turn
                    .get("error")
                    .and_then(|error| error.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Codex turn 执行失败")
                    .to_string(),
            }],
        }
    }
}

fn extract_mcp_task_plan(item: &Value) -> Option<Vec<WorkBuddyPlanItem>> {
    let args = match item.get("arguments") {
        Some(Value::Object(map)) => Some(Value::Object(map.clone())),
        Some(Value::String(raw)) => serde_json::from_str::<Value>(raw).ok(),
        _ => None,
    }?;
    let steps = args
        .get("steps")
        .or_else(|| args.get("plan"))
        .and_then(Value::as_array)?;
    let items: Vec<WorkBuddyPlanItem> = steps
        .iter()
        .enumerate()
        .filter_map(|(index, step)| {
            let content = step
                .get("content")
                .or_else(|| step.get("step"))
                .and_then(Value::as_str)?
                .trim()
                .to_string();
            if content.is_empty() {
                return None;
            }
            let status = match step
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("pending")
            {
                "in_progress" | "inProgress" => "in_progress",
                "completed" => "completed",
                "cancelled" => "cancelled",
                _ => "pending",
            };
            Some(WorkBuddyPlanItem {
                id: format!("step-{}", index + 1),
                content: sanitize_text(&content),
                status: status.to_string(),
            })
        })
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

fn tool_identity(item: &Value) -> Option<(String, String)> {
    let id = item.get("id")?.as_str()?.to_string();
    let name = match item.get("type")?.as_str()? {
        "commandExecution" => "shell",
        "fileChange" => "apply_patch",
        "mcpToolCall" => item
            .get("tool")
            .and_then(Value::as_str)
            .unwrap_or("mcp_tool"),
        "webSearch" => "web_search",
        _ => return None,
    };
    Some((id, name.to_string()))
}

fn value_id(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| value.to_string())
}

fn string_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn u32_field(value: &Value, key: &str) -> u32 {
    value
        .get(key)
        .and_then(Value::as_u64)
        .unwrap_or_default()
        .min(u32::MAX as u64) as u32
}

const MAX_EVENT_TEXT_BYTES: usize = 12_000;
const REDACTED: &str = "[REDACTED]";
const TRUNCATED: &str = "\n[TRUNCATED]";

fn sanitize_value(value: &Value) -> Value {
    match value {
        Value::Object(object) => Value::Object(
            object
                .iter()
                .map(|(key, value)| {
                    let value = if is_sensitive_key(key) {
                        Value::String(REDACTED.to_string())
                    } else {
                        sanitize_value(value)
                    };
                    (key.clone(), value)
                })
                .collect(),
        ),
        Value::Array(values) => Value::Array(values.iter().map(sanitize_value).collect()),
        Value::String(text) => Value::String(sanitize_text(text)),
        _ => value.clone(),
    }
}

fn is_sensitive_key(key: &str) -> bool {
    let normalized = key
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect::<String>();
    matches!(
        normalized.as_str(),
        "apikey"
            | "authorization"
            | "accesstoken"
            | "refreshtoken"
            | "token"
            | "secret"
            | "clientsecret"
            | "password"
            | "passwd"
            | "cookie"
            | "setcookie"
            | "privatekey"
    )
}

fn sanitize_text(text: &str) -> String {
    let normalized = strip_ansi_and_controls(text)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let redacted = normalized
        .lines()
        .map(redact_sensitive_line)
        .collect::<Vec<_>>()
        .join("\n");
    truncate_utf8(&redacted, MAX_EVENT_TEXT_BYTES)
}

fn strip_ansi_and_controls(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\u{001b}' {
            if chars.next_if_eq(&'[').is_some() {
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            continue;
        }
        if !ch.is_control() || matches!(ch, '\n' | '\r' | '\t') {
            output.push(ch);
        }
    }
    output
}

fn redact_sensitive_line(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    const MARKERS: [&str; 8] = [
        "api_key=",
        "api-key=",
        "apikey=",
        "access_token=",
        "access-token=",
        "authorization=",
        "authorization:",
        "bearer ",
    ];
    for marker in MARKERS {
        if let Some(index) = lower.find(marker) {
            let value_start = index + marker.len();
            return format!(
                "{}{}{}",
                &line[..index],
                &line[index..value_start],
                REDACTED
            );
        }
    }
    line.to_string()
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let content_bytes = max_bytes.saturating_sub(TRUNCATED.len());
    let mut boundary = content_bytes.min(text.len());
    while boundary > 0 && !text.is_char_boundary(boundary) {
        boundary -= 1;
    }
    let mut output = String::with_capacity(max_bytes);
    output.push_str(&text[..boundary]);
    output.push_str(TRUNCATED);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_runtime::protocol::{RpcNotification, RpcRequest};
    use serde_json::json;

    #[test]
    fn maps_agent_message_delta_without_narration() {
        let mut adapter = CodexEventAdapter::default();
        let events = adapter.adapt_notification(&RpcNotification {
            method: "item/agentMessage/delta".to_string(),
            params: json!({"threadId":"th1","turnId":"tu1","itemId":"i1","delta":"你好"}),
        });

        assert_eq!(
            events,
            vec![WorkBuddyEvent::TextDelta {
                delta: "你好".into()
            }]
        );
    }

    #[test]
    fn streams_reasoning_summary_but_drops_raw_reasoning() {
        let mut adapter = CodexEventAdapter::default();
        let summary_start = adapter.adapt_notification(&RpcNotification {
            method: "item/reasoning/summaryPartAdded".to_string(),
            params: json!({"itemId":"reasoning-1","summaryIndex":0}),
        });
        let summary_delta = adapter.adapt_notification(&RpcNotification {
            method: "item/reasoning/summaryTextDelta".to_string(),
            params: json!({"itemId":"reasoning-1","summaryIndex":0,"delta":"正在核对素材"}),
        });
        let raw = adapter.adapt_notification(&RpcNotification {
            method: "item/reasoning/textDelta".to_string(),
            params: json!({"itemId":"reasoning-1","contentIndex":0,"delta":"hidden chain of thought"}),
        });

        assert_eq!(
            summary_start,
            vec![WorkBuddyEvent::ReasoningSummaryStart {
                id: "reasoning-1".into(),
                summary_index: 0,
            }]
        );
        assert_eq!(
            summary_delta,
            vec![WorkBuddyEvent::ReasoningSummaryDelta {
                id: "reasoning-1".into(),
                summary_index: 0,
                delta: "正在核对素材".into(),
            }]
        );
        assert!(raw.is_empty());
    }

    #[test]
    fn cleans_streaming_command_output() {
        let mut adapter = CodexEventAdapter::default();
        let events = adapter.adapt_notification(&RpcNotification {
            method: "item/commandExecution/outputDelta".to_string(),
            params: json!({
                "itemId":"cmd-1",
                "delta":"\u{001b}[32mok\u{001b}[0m\r\napi_key=top-secret"
            }),
        });

        assert_eq!(
            events,
            vec![WorkBuddyEvent::ToolOutputDelta {
                id: "cmd-1".into(),
                delta: "ok\napi_key=[REDACTED]".into(),
            }]
        );
    }

    #[test]
    fn redacts_sensitive_tool_fields_and_limits_output() {
        let mut adapter = CodexEventAdapter::default();
        let completed = adapter.adapt_notification(&RpcNotification {
            method: "item/completed".to_string(),
            params: json!({
                "item": {
                    "id":"mcp-1",
                    "type":"mcpToolCall",
                    "tool":"publish",
                    "status":"completed",
                    "arguments": {
                        "api_key":"input-secret",
                        "nested":{"authorization":"Bearer nested-secret"}
                    },
                    "result": {
                        "content":"x".repeat(30_000),
                        "access_token":"result-secret"
                    }
                }
            }),
        });
        let serialized = serde_json::to_string(&completed).expect("serialize events");

        assert!(!serialized.contains("input-secret"));
        assert!(!serialized.contains("nested-secret"));
        assert!(!serialized.contains("result-secret"));
        assert!(serialized.contains("[REDACTED]"));
        assert!(serialized.contains("[TRUNCATED]"));
        assert!(serialized.len() < 20_000);
    }

    #[test]
    fn maps_command_lifecycle_to_tool_events() {
        let mut adapter = CodexEventAdapter::default();
        let started = adapter.adapt_notification(&RpcNotification {
            method: "item/started".to_string(),
            params: json!({
                "threadId":"th1","turnId":"tu1","startedAtMs":1,
                "item":{"id":"cmd1","type":"commandExecution","command":"npm test","cwd":"/work","status":"inProgress","commandActions":[]}
            }),
        });
        let completed = adapter.adapt_notification(&RpcNotification {
            method: "item/completed".to_string(),
            params: json!({
                "threadId":"th1","turnId":"tu1","completedAtMs":2,
                "item":{"id":"cmd1","type":"commandExecution","command":"npm test","cwd":"/work","status":"completed","commandActions":[],"aggregatedOutput":"39 tests passed","exitCode":0}
            }),
        });

        assert!(matches!(
            started.as_slice(),
            [WorkBuddyEvent::ToolStart { id, name, .. }] if id == "cmd1" && name == "shell"
        ));
        assert!(matches!(
            completed.as_slice(),
            [WorkBuddyEvent::ToolEnd { id, result, is_error, .. }]
                if id == "cmd1" && result == "39 tests passed" && !is_error
        ));
    }

    #[test]
    fn maps_authoritative_plan_and_normalizes_status() {
        let mut adapter = CodexEventAdapter::default();
        let events = adapter.adapt_notification(&RpcNotification {
            method: "turn/plan/updated".to_string(),
            params: json!({
                "threadId":"th1","turnId":"tu1","explanation":null,
                "plan":[
                    {"step":"读取 CSV","status":"inProgress"},
                    {"step":"生成 PPT","status":"pending"}
                ]
            }),
        });

        assert_eq!(
            events,
            vec![WorkBuddyEvent::PlanUpdate {
                items: vec![
                    WorkBuddyPlanItem {
                        id: "step-1".into(),
                        content: "读取 CSV".into(),
                        status: "in_progress".into()
                    },
                    WorkBuddyPlanItem {
                        id: "step-2".into(),
                        content: "生成 PPT".into(),
                        status: "pending".into()
                    },
                ]
            }]
        );
    }

    #[test]
    fn completed_turn_emits_closing_and_done_with_latest_usage() {
        let mut adapter = CodexEventAdapter::default();
        adapter.adapt_notification(&RpcNotification {
            method: "thread/tokenUsage/updated".to_string(),
            params: json!({
                "threadId":"th1","turnId":"tu1",
                "tokenUsage":{
                    "last":{"inputTokens":120,"cachedInputTokens":20,"outputTokens":30,"reasoningOutputTokens":5,"totalTokens":150},
                    "total":{"inputTokens":500,"cachedInputTokens":100,"outputTokens":80,"reasoningOutputTokens":10,"totalTokens":580},
                    "modelContextWindow":128000
                }
            }),
        });
        let events = adapter.adapt_notification(&RpcNotification {
            method: "turn/completed".to_string(),
            params: json!({"threadId":"th1","turn":{"id":"tu1","status":"completed","items":[]}}),
        });

        assert_eq!(
            events,
            vec![
                WorkBuddyEvent::RunStatus {
                    iteration: 1,
                    phase: "closing".into(),
                    detail: "任务已完成".into()
                },
                WorkBuddyEvent::Done {
                    total_input_tokens: 500,
                    total_output_tokens: 80
                }
            ]
        );
    }

    #[test]
    fn maps_command_approval_to_existing_permission_ui_contract() {
        let adapter = CodexEventAdapter::default();
        let event = adapter.adapt_request(&RpcRequest {
            id: json!("approve-1"),
            method: "item/commandExecution/requestApproval".to_string(),
            params: json!({"itemId":"cmd1","command":"npm install","cwd":"/work","reason":"需要安装依赖"}),
        });

        assert_eq!(
            event,
            Some(WorkBuddyEvent::PermissionRequest {
                request_id: "approve-1".into(),
                tool_name: "shell".into(),
                tool_input: json!({"itemId":"cmd1","command":"npm install","cwd":"/work","reason":"需要安装依赖"}),
                description: "需要安装依赖".into(),
                allow_for_session: false,
            })
        );
    }

    #[test]
    fn surfaces_mcp_tool_approval_instead_of_leaving_the_turn_pending() {
        let adapter = CodexEventAdapter::default();
        let event = adapter.adapt_request(&RpcRequest {
            id: json!(42),
            method: "mcpServer/elicitation/request".to_string(),
            params: json!({
                "threadId":"thread-1","serverName":"windows_desktop","mode":"form",
                "message":"允许打开软件吗？",
                "_meta":{"codex_approval_kind":"mcp_tool_call","tool_name":"windows_launch","tool_params":{"app":"notepad"},"persist":["session","always"]},
                "requestedSchema":{"type":"object","properties":{}}
            }),
        });
        assert!(
            matches!(event, Some(WorkBuddyEvent::PermissionRequest { tool_name, description, allow_for_session, .. })
            if tool_name == "windows_desktop/windows_launch" && description == "允许打开软件吗？" && allow_for_session)
        );
    }

    #[test]
    fn resolves_a_pending_permission_when_codex_clears_the_request() {
        let mut adapter = CodexEventAdapter::default();
        assert_eq!(
            adapter.adapt_notification(&RpcNotification {
                method: "serverRequest/resolved".into(),
                params: json!({"threadId":"thread-1","requestId":42}),
            }),
            vec![WorkBuddyEvent::PermissionResolved {
                request_id: "42".into()
            }]
        );
    }
}
