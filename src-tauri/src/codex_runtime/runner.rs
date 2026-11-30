use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexPermissionMode {
    Restricted,
    Approval,
    FullAccess,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodexSandboxMode {
    ReadOnly,
    WorkspaceWrite,
    FullAccess,
}

impl CodexSandboxMode {
    pub const fn from_permissions(
        mode: CodexPermissionMode,
        allow_outside_workspace: bool,
    ) -> Self {
        match (mode, allow_outside_workspace) {
            (CodexPermissionMode::Restricted, _) => Self::ReadOnly,
            (_, true) => Self::FullAccess,
            (_, false) => Self::WorkspaceWrite,
        }
    }

    pub const fn sandbox(self) -> &'static str {
        match self {
            Self::ReadOnly => "read-only",
            Self::WorkspaceWrite => "workspace-write",
            Self::FullAccess => "danger-full-access",
        }
    }
}

impl CodexPermissionMode {
    pub const fn approval_policy(self) -> &'static str {
        match self {
            Self::Restricted => "untrusted",
            Self::Approval => "on-request",
            Self::FullAccess => "never",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexAttachment {
    pub path: String,
    pub name: String,
    pub media_type: String,
}

#[derive(Debug, Clone)]
pub struct CodexTurnOptions {
    pub content: String,
    pub workspace_root: String,
    pub provider: String,
    pub model: String,
    pub permission_mode: CodexPermissionMode,
    pub sandbox_mode: CodexSandboxMode,
    pub confirm_shell_commands: bool,
    pub confirm_file_writes: bool,
    pub confirm_mcp_tool_calls: bool,
    pub developer_instructions: Option<String>,
    pub attachments: Vec<CodexAttachment>,
}

pub fn harmony_identity_instructions(provider: &str, model: &str) -> String {
    let search_instructions = if uses_harmony_web_search(provider) {
        "\n如需联网查证，在当前会话中优先调用 WorkBuddy MCP 的 harmony_web_search。只传公开检索词，不传私有文件内容、凭据或会话历史。把返回的来源作为资料，并在答案中引用实际取得的链接。若工具被关闭、拒绝或失败，明确说明，勿自动改用命令行抓取或浏览器搜索；用户明确要求浏览某个页面时，仍可使用浏览器。"
    } else {
        ""
    };
    let provider = serde_json::to_string(provider).expect("provider ID is serializable");
    let model = serde_json::to_string(model).expect("model ID is serializable");
    format!(
        "你是小亨，Harmony Work 的桌面 AI 工作伙伴。直接协助用户完成任务。当前会话配置的提供商 ID 是 {provider}，模型 ID 是 {model}。用户询问当前模型时，以这两个实际配置值回答；不要根据模型模板、历史对话或模型自述猜测。若服务端可能再次路由，仅说明这是客户端选择的配置，勿声称已核实服务端部署。通常按产品身份介绍自己，无需主动谈底层实现；用户明确询问技术实现时如实回答。{search_instructions}"
    )
}

pub(crate) fn uses_harmony_web_search(provider: &str) -> bool {
    cfg!(any(windows, target_os = "macos")) && provider == "harmony"
}

fn apply_search_config(params: &mut Value, provider: &str) {
    if uses_harmony_web_search(provider) {
        params["config"] = json!({"web_search": "disabled"});
    }
}

pub fn thread_start_params(options: &CodexTurnOptions) -> Value {
    let mut params = json!({
        "approvalPolicy": options.permission_mode.approval_policy(),
        "approvalsReviewer": "user",
        "cwd": options.workspace_root,
        "developerInstructions": options.developer_instructions,
        "ephemeral": false,
        "model": options.model,
        "modelProvider": options.provider,
        "personality": "pragmatic",
        "sandbox": options.sandbox_mode.sandbox(),
        "threadSource": "harmony-work"
    });
    apply_search_config(&mut params, &options.provider);
    params
}

pub fn thread_resume_params(thread_id: &str, options: &CodexTurnOptions) -> Value {
    let mut params = json!({
        "threadId": thread_id,
        "approvalPolicy": options.permission_mode.approval_policy(),
        "approvalsReviewer": "user",
        "cwd": options.workspace_root,
        "developerInstructions": options.developer_instructions,
        "model": options.model,
        "modelProvider": options.provider,
        "personality": "pragmatic",
        "sandbox": options.sandbox_mode.sandbox()
    });
    apply_search_config(&mut params, &options.provider);
    params
}

pub fn turn_start_params(thread_id: &str, options: &CodexTurnOptions) -> Value {
    let mut input = vec![json!({"type": "text", "text": options.content})];
    input.extend(options.attachments.iter().map(|attachment| {
        if attachment.media_type.starts_with("image/") {
            json!({"type": "localImage", "path": attachment.path})
        } else {
            json!({"type": "mention", "name": attachment.name, "path": attachment.path})
        }
    }));
    json!({
        "threadId": thread_id,
        "input": input,
        "approvalPolicy": options.permission_mode.approval_policy(),
        "cwd": options.workspace_root,
        "sandbox": options.sandbox_mode.sandbox(),
        "model": options.model
    })
}

pub fn extract_thread_id(response: &Value) -> Option<&str> {
    response
        .get("thread")
        .and_then(|thread| thread.get("id"))
        .and_then(Value::as_str)
}

pub fn extract_turn_id(response: &Value) -> Option<&str> {
    response
        .get("turn")
        .and_then(|turn| turn.get("id"))
        .and_then(Value::as_str)
}

pub fn approval_result(approved: bool, for_session: bool) -> Value {
    let decision = match (approved, for_session) {
        (true, true) => "acceptForSession",
        (true, false) => "accept",
        (false, _) => "decline",
    };
    json!({"decision": decision})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn options(mode: CodexPermissionMode) -> CodexTurnOptions {
        CodexTurnOptions {
            content: "分析附件".to_string(),
            workspace_root: "/work/project".to_string(),
            provider: "deepseek".to_string(),
            model: "deepseek-v4-pro".to_string(),
            permission_mode: mode,
            sandbox_mode: match mode {
                CodexPermissionMode::Restricted => CodexSandboxMode::ReadOnly,
                CodexPermissionMode::Approval => CodexSandboxMode::WorkspaceWrite,
                CodexPermissionMode::FullAccess => CodexSandboxMode::FullAccess,
            },
            confirm_shell_commands: false,
            confirm_file_writes: true,
            confirm_mcp_tool_calls: true,
            developer_instructions: Some("你是小亨，运行于 Harmony Work".to_string()),
            attachments: vec![
                CodexAttachment {
                    path: "/work/reference.png".to_string(),
                    name: "reference.png".to_string(),
                    media_type: "image/png".to_string(),
                },
                CodexAttachment {
                    path: "/work/data.csv".to_string(),
                    name: "data.csv".to_string(),
                    media_type: "text/csv".to_string(),
                },
            ],
        }
    }

    #[test]
    fn maps_workbuddy_permission_modes_to_codex_contract() {
        assert_eq!(
            thread_start_params(&options(CodexPermissionMode::Restricted))["sandbox"],
            "read-only"
        );
        assert_eq!(
            thread_start_params(&options(CodexPermissionMode::Approval))["approvalPolicy"],
            "on-request"
        );
        let full = thread_start_params(&options(CodexPermissionMode::FullAccess));
        assert_eq!(full["sandbox"], "danger-full-access");
        assert_eq!(full["approvalPolicy"], "never");
    }

    #[test]
    fn replaces_native_search_for_harmony_on_windows_and_macos() {
        let platform_enabled = cfg!(any(windows, target_os = "macos"));
        let mut options = options(CodexPermissionMode::Approval);
        options.provider = "harmony".into();
        for params in [thread_start_params(&options), thread_resume_params("t", &options)] {
            assert_eq!(params["config"]["web_search"].as_str(), platform_enabled.then_some("disabled"));
        }
        assert_eq!(
            harmony_identity_instructions("harmony", "deepseek-flash").contains("harmony_web_search"),
            platform_enabled
        );
        options.provider = "deepseek".into();
        assert!(thread_start_params(&options).get("config").is_none());
        assert!(thread_resume_params("t", &options).get("config").is_none());
        assert!(!harmony_identity_instructions("deepseek", "deepseek-flash").contains("harmony_web_search"));
    }

    #[test]
    fn runtime_regression_foreground_keeps_approval_and_sandbox_independent() {
        for mode in [
            CodexPermissionMode::Restricted,
            CodexPermissionMode::Approval,
            CodexPermissionMode::FullAccess,
        ] {
            for outside in [false, true] {
                let mut options = options(mode);
                options.sandbox_mode = CodexSandboxMode::from_permissions(mode, outside);
                for params in [
                    thread_start_params(&options),
                    thread_resume_params("t", &options),
                    turn_start_params("t", &options),
                ] {
                    assert_eq!(params["sandbox"], options.sandbox_mode.sandbox());
                    assert_eq!(params["approvalPolicy"], mode.approval_policy());
                }
            }
        }
    }

    #[test]
    fn identity_instructions_ground_the_selected_provider_and_model() {
        let instructions = harmony_identity_instructions("harmony", "deepseek-v4-flash");
        assert!(instructions.contains("小亨"));
        assert!(instructions.contains("deepseek-v4-flash"));
        assert!(instructions.contains("harmony"));
        assert!(!instructions.contains("Codex app-server"));
        assert!(!instructions.contains("GPT-5"));
    }

    #[test]
    fn turn_contains_only_new_text_and_native_attachments() {
        let params = turn_start_params("thread-1", &options(CodexPermissionMode::Approval));
        assert_eq!(params["input"].as_array().expect("input").len(), 3);
        assert_eq!(params["input"][0], json!({"type":"text","text":"分析附件"}));
        assert_eq!(params["input"][1]["type"], "localImage");
        assert_eq!(params["input"][2]["type"], "mention");
        assert!(params.get("history").is_none());
        assert!(params.get("messages").is_none());
    }

    #[test]
    fn extracts_v2_thread_and_turn_ids() {
        assert_eq!(
            extract_thread_id(&json!({"thread":{"id":"th1"}})),
            Some("th1")
        );
        assert_eq!(extract_turn_id(&json!({"turn":{"id":"tu1"}})), Some("tu1"));
    }

    #[test]
    fn approval_can_be_scoped_to_single_action_or_session() {
        assert_eq!(approval_result(true, false), json!({"decision":"accept"}));
        assert_eq!(
            approval_result(true, true),
            json!({"decision":"acceptForSession"})
        );
        assert_eq!(approval_result(false, true), json!({"decision":"decline"}));
    }

    #[test]
    fn full_filesystem_access_is_independent_from_confirmation_policy() {
        let mut opts = options(CodexPermissionMode::Approval);
        opts.sandbox_mode = CodexSandboxMode::FullAccess;
        let params = thread_start_params(&opts);
        assert_eq!(params["approvalPolicy"], "on-request");
        assert_eq!(params["sandbox"], "danger-full-access");
    }
}
