import { portalEffectsEnabled } from "../PortalEffects/portalLight";
import { useState, useEffect, useCallback, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { KeyRound, Settings2, Trash2 } from "lucide-react";
import { RootState, settingsActions } from "../../store";
import {
  settingsApi,
  accountSettingsSyncApi,
  gatewayApi,
  primaryChannelApi,
  systemApi,
  wechatApi,
  enterpriseCapabilityApi,
  Settings as SettingsData,
  ChannelInfo,
  RuntimeCheckItem,
  SystemDependencyItem,
  PrivilegeElevationCheckItem,
  SshServerConfig,
  LlmProviderConfig,
  ProviderModelInfo,
  EnterpriseCapabilityStatus,
  EnterpriseCapabilityTestResult,
  type PrimaryChannelId,
  type PrimaryChannelSetupResult,
  readRememberedMarketingUser,
  windowApi,
} from "../../services/tauri";
import { setLanguage } from "../../i18n";
import AccountSettingsSyncPanel from "./AccountSettingsSyncPanel";
import SettingsNavigation from "./SettingsNavigation";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settingsSections";
import Tools from "../Tools";
import AuditLog from "../AuditLog";
import DebugPanel from "../Debug";
import Diagnostics from "../Diagnostics";
import Memory from "../Memory";
import { localizedDependencyRemediation, localizedPrivilegeElevationRemediation } from "../../utils/systemDependencies";
import { FONT_SCALE_OPTIONS, getFontScale, setFontScale, type FontScale } from "../../utils/fontScale";
import { preferEnterpriseCapabilityDiagnostics } from "../../utils/enterpriseCapability";
import { primaryChannelStatusLabel } from "./channelLifecycle";
import { embeddingModelItems, selectedEmbeddingModel } from "./embeddingModels";
import { buildSettingsPatch, changedSettingsFields } from "./settingsPatch";
import { mainChatCapability } from "../../utils/providerCapabilities";
import { mainChatSelectionError, mainChatSettingsError } from "./mainChatSettings";
import AppDropdown from "../ui/AppDropdown";
import "./Settings.css";

type EnterprisePlatformId = "feishu" | "wecom" | "dingtalk";
const IS_MACOS = navigator.userAgent.includes("Macintosh");

const LLM_PROVIDER_OPTIONS = [
  { id: "anthropic", labelKey: "settings.providerAnthropic", icon: "🟧", baseUrl: "https://api.anthropic.com/v1", keyField: "anthropic_api_key", placeholder: "claude-sonnet-4-5" },
  { id: "openai", labelKey: "settings.providerOpenai", icon: "◎", baseUrl: "https://api.openai.com/v1", keyField: "openai_api_key", placeholder: "gpt-4o" },
  { id: "deepseek", labelKey: "settings.providerDeepseek", icon: "🐳", baseUrl: "https://api.deepseek.com/v1", keyField: "deepseek_api_key", placeholder: "deepseek-chat" },
  { id: "qwen", labelKey: "settings.providerQwen", icon: "☁️", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyField: "qwen_api_key", placeholder: "qwen3-max" },
  { id: "minimax", labelKey: "settings.providerMinimax", icon: "〽️", baseUrl: "https://api.minimax.io/v1", keyField: "minimax_api_key", placeholder: "MiniMax-M2.5" },
  { id: "zhipu", labelKey: "settings.providerZhipu", icon: "🧠", baseUrl: "https://api.z.ai/api/paas/v4", keyField: "zhipu_api_key", placeholder: "glm-5" },
  { id: "kimi", labelKey: "settings.providerKimi", icon: "🌙", baseUrl: "https://api.moonshot.cn/v1", keyField: "kimi_api_key", placeholder: "kimi-k2.5" },
  { id: "siliconflow", labelKey: "settings.providerSiliconflow", icon: "⚡", baseUrl: "https://api.siliconflow.cn/v1", keyField: "siliconflow_api_key", placeholder: "deepseek-ai/DeepSeek-V3" },
  { id: "harmony", labelKey: "settings.providerHarmony", icon: "🫧", baseUrl: HARMONY_API_BASE, keyField: "harmony_api_key", placeholder: "deepseek-v4-flash" },
  { id: "custom", labelKey: "settings.providerCustom", icon: "🔌", baseUrl: "", keyField: "openai_api_key", placeholder: "model-name" },
] as const;

type LlmProviderId = typeof LLM_PROVIDER_OPTIONS[number]["id"];

function providerMeta(provider?: string) {
  return LLM_PROVIDER_OPTIONS.find((p) => p.id === provider) ?? LLM_PROVIDER_OPTIONS[0];
}

function uniqStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  values.forEach((v) => {
    const s = (v ?? "").trim();
    if (s && !out.includes(s)) out.push(s);
  });
  return out;
}

const DEFAULT_SETTINGS: SettingsData = {
  anthropic_api_key: "",
  openai_api_key: "",
  deepseek_api_key: "",
  qwen_api_key: "",
  provider: "harmony",
  model: "deepseek-v4-flash",
  custom_base_url: "",
  workspace_root: "",
  allow_outside_workspace: false,
  policy_mode: "balanced",
  language: "zh",
  max_tokens: 8192,
  context_window: 128000,
  confirm_shell_commands: false,
  confirm_file_writes: true,
  confirm_mcp_tool_calls: true,
  browser_headless: true,
  feishu_app_id: "",
  feishu_app_secret: "",
  feishu_domain: "feishu",
  feishu_enabled: false,
  wecom_bot_id: "",
  wecom_bot_secret: "",
  wecom_enabled: false,
  wechat_enabled: false,
  wechat_gateway_token: "",
  wechat_gateway_port: 18789,
  wechat_bot_token: "",
  wechat_base_url: "",
  wechat_bot_id: "",
  im_auto_minimal_mode: true,
  im_message_mode: "queue",
  vision_use_main_llm: true,
  vision_provider: "",
  vision_model: "",
  vision_api_key: "",
  vision_base_url: "",
  dingtalk_app_key: "",
  dingtalk_app_secret: "",
  dingtalk_robot_code: "",
  dingtalk_corp_id: "",
  dingtalk_agent_id: "",
  dingtalk_mcp_url: "",
  dingtalk_enabled: false,
  telegram_bot_token: "",
  telegram_enabled: false,
  slack_webhook_url: "",
  slack_enabled: false,
  discord_webhook_url: "",
  discord_enabled: false,
  teams_webhook_url: "",
  teams_enabled: false,
  matrix_homeserver: "",
  matrix_access_token: "",
  matrix_room_id: "",
  matrix_enabled: false,
  webhook_outbound_url: "",
  webhook_auth_token: "",
  webhook_enabled: false,
  // Email
  smtp_host: "",
  smtp_port: 587,
  smtp_username: "",
  smtp_password: "",
  imap_host: "",
  imap_port: 993,
  smtp_from_name: "",
  email_enabled: false,
  // User Tool configs
  minimax_api_key: "",
  zhipu_api_key: "",
  kimi_api_key: "",
  siliconflow_api_key: "",
  harmony_api_key: "",
  memory_embedding_model: "",
  harvis_image_model: "",
  harvis_video_model: "",
  harvis_music_model: "",
  harvis_tts_model: "",
  enabled_models: [],
  available_models: [],
  user_tool_configs: {},
  // Builtin tool switches
  builtin_tool_enabled: {},
  // Agent config
  max_iterations: 50,
  auto_compact_input_tokens_threshold: 200000,
  compaction_micro_percent: 60,
  compaction_auto_percent: 80,
  compaction_full_percent: 95,
  max_tool_result_tokens: 8000,
  summary_model: "",
  project_instruction_budget_chars: 8000,
  enable_project_instructions: true,
  xiaoheng_personal_prompt: "",
  llm_read_timeout_secs: 120,
  koi_timeout_secs: 600,
  heartbeat_enabled: true,
  heartbeat_interval_mins: 30,
  heartbeat_prompt: "",
  vision_enabled: false,
  enable_streaming: false,
  ssh_servers: [],
  llm_providers: [],
  allow_multiple_instances: false,
};

interface SettingsProps {
  theme: 'violet' | 'gold';
  setTheme: (theme: 'violet' | 'gold', origin?: Pick<MouseEvent, 'clientX' | 'clientY'>) => void;
  initialSection?: SettingsSection;
  onOpenTools?: () => void;
}

export default function Settings({ theme, setTheme, initialSection, onOpenTools }: SettingsProps) {
  const { t } = useTranslation();
  const dispatch = useDispatch();
  const { settings } = useSelector((s: RootState) => s.settings);
  const [form, setForm] = useState<SettingsData>({ ...DEFAULT_SETTINGS });
  const baseline = useRef<SettingsData>({ ...DEFAULT_SETTINGS });
  const [harvisModelOptions, setHarvisModelOptions] = useState<ProviderModelInfo[]>([]);
  const [embeddingModelsLoading, setEmbeddingModelsLoading] = useState(false);
  const [embeddingModelsError, setEmbeddingModelsError] = useState<string | null>(null);
  const [embeddingMenuOpen, setEmbeddingMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveWarning, setSaveWarning] = useState<string | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [gatewayStatus, setGatewayStatus] = useState<ChannelInfo[]>([]);
  const [gatewayConnecting, setGatewayConnecting] = useState(false);
  const [gatewayDisconnecting, setGatewayDisconnecting] = useState(false);
  const [gatewayMsg, setGatewayMsg] = useState<string | null>(null);
  const [runtimes, setRuntimes] = useState<RuntimeCheckItem[]>([]);
  const [runtimesLoading, setRuntimesLoading] = useState(false);
  const [runtimesSettingKey, setRuntimesSettingKey] = useState<string | null>(null);
  const [systemDependencies, setSystemDependencies] = useState<SystemDependencyItem[]>([]);
  const [systemDependenciesLoading, setSystemDependenciesLoading] = useState(false);
  const [privilegeElevationChecks, setPrivilegeElevationChecks] = useState<PrivilegeElevationCheckItem[]>([]);
  const [privilegeElevationLoading, setPrivilegeElevationLoading] = useState(false);
  const [systemDependencyActionKey, setSystemDependencyActionKey] = useState<string | null>(null);
  const [systemDependencyActionError, setSystemDependencyActionError] = useState<string | null>(null);
  const [defaultWorkspace, setDefaultWorkspace] = useState<string>("");
  const [capabilityStatus, setCapabilityStatus] = useState<Partial<Record<EnterprisePlatformId, EnterpriseCapabilityStatus>>>({});
  const [capabilityLoading, setCapabilityLoading] = useState<Partial<Record<EnterprisePlatformId, boolean>>>({});
  const [capabilityTesting, setCapabilityTesting] = useState<Partial<Record<EnterprisePlatformId, boolean>>>({});
  const [capabilityTest, setCapabilityTest] = useState<Partial<Record<EnterprisePlatformId, EnterpriseCapabilityTestResult | null>>>({});
  const [capabilityMsg, setCapabilityMsg] = useState<Partial<Record<EnterprisePlatformId, string | null>>>({});
  const [primaryChannelSetup, setPrimaryChannelSetup] = useState<Partial<Record<PrimaryChannelId, PrimaryChannelSetupResult>>>({});
  const [primaryChannelSetupBusy, setPrimaryChannelSetupBusy] = useState<Partial<Record<PrimaryChannelId, boolean>>>({});
  const [fontScale, setFontScaleState] = useState<FontScale>(() => getFontScale());
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection ?? "account-cloud");

  useEffect(() => {
    setActiveSection(initialSection ?? "account-cloud");
  }, [initialSection]);

  // WeChat binding flow
  const [wechatQr, setWechatQr] = useState<string | null>(null);
  const [wechatBindState, setWechatBindState] = useState<"idle" | "loading" | "scan" | "scaned" | "success" | "error">("idle");
  const [wechatBindError, setWechatBindError] = useState<string | null>(null);

  const refreshWechatBinding = async () => {
    const latest = await settingsApi.get();
    const fields = {
      wechat_enabled: latest.wechat_enabled,
      wechat_gateway_token: latest.wechat_gateway_token,
      wechat_gateway_port: latest.wechat_gateway_port,
      wechat_bot_token: latest.wechat_bot_token,
      wechat_base_url: latest.wechat_base_url,
      wechat_bot_id: latest.wechat_bot_id,
    };
    baseline.current = { ...baseline.current, ...fields };
    setForm(previous => ({ ...previous, ...fields }));
  };

  const handleWechatBind = async () => {
    setWechatBindState("loading");
    setWechatQr(null);
    setWechatBindError(null);
    try {
      const result = await wechatApi.startLogin();
      if (result.connected) {
        await refreshWechatBinding();
        setWechatBindState("success");
      } else if (result.qr_data_url && result.qrcode_token) {
        setWechatQr(result.qr_data_url);
        setWechatBindState("scan");
        // Start polling for scan status
        pollWechatStatus(result.qrcode_token);
      } else {
        setWechatBindState("error");
        setWechatBindError(result.message);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setWechatBindState("error");
      setWechatBindError(msg);
    }
  };

  const pollWechatStatus = async (token: string) => {
    const maxAttempts = 150; // ~5 minutes at 2s intervals
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise(r => setTimeout(r, 2000));
      try {
        const status = await wechatApi.pollLogin(token);
        if (status.connected) {
          setWechatBindState("success");
          setWechatQr(null);
          try {
            await initializePrimaryChannel("wechat");
            await refreshWechatBinding();
          } catch (error) {
            setWechatBindState("error");
            setWechatBindError(error instanceof Error ? error.message : String(error));
          }
          return;
        }
        if (status.message === "scaned") {
          setWechatBindState("scaned");
        }
        if (status.message === "expired") {
          setWechatBindState("error");
          setWechatBindError(t("settings.wechatQrExpired"));
          return;
        }
      } catch {
        // network hiccup, keep polling
      }
    }
    setWechatBindState("error");
    setWechatBindError(t("settings.wechatBindFailed"));
  };

  // SSH Servers
  const [sshServers, setSshServers] = useState<SshServerConfig[]>([]);
  const [sshEditIdx, setSshEditIdx] = useState<number | null>(null);
  const [sshEditForm, setSshEditForm] = useState<SshServerConfig>({ id: "", label: "", host: "", port: 22, username: "", password: "", private_key: "" });
  const [sshShowPassword, setSshShowPassword] = useState(false);

  // Named LLM Providers
  const EMPTY_LLM_PROVIDER: LlmProviderConfig = { id: "", label: "", provider: "harmony", model: "", enabled_models: [], available_models: [], api_key: "", base_url: "", max_tokens: 0 };
  const [llmProviders, setLlmProviders] = useState<LlmProviderConfig[]>([]);
  const draft = { ...form, ssh_servers: sshServers, llm_providers: llmProviders };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [llmEditIdx, setLlmEditIdx] = useState<number | null>(null);
  const [llmEditForm, setLlmEditForm] = useState<LlmProviderConfig>(EMPTY_LLM_PROVIDER);
  const [llmShowKey, setLlmShowKey] = useState(false);
  const [globalModelLoading, setGlobalModelLoading] = useState(false);
  const [globalModelError, setGlobalModelError] = useState<string | null>(null);
  const [namedModelLoading, setNamedModelLoading] = useState(false);
  const [namedModelError, setNamedModelError] = useState<string | null>(null);

  // Load default workspace path from backend on mount
  useEffect(() => {
    settingsApi.getDefaultWorkspace().then(setDefaultWorkspace).catch(() => {});
  }, []);

  useEffect(() => {
    if (settings) {
      const merged = { ...DEFAULT_SETTINGS, ...settings };
      // If workspace_root is empty, fill with default
      if (!merged.workspace_root?.trim() && defaultWorkspace) {
        merged.workspace_root = defaultWorkspace;
      }
      const rebased = { ...merged, ...changedSettingsFields(baseline.current, draftRef.current) };
      baseline.current = merged;
      setForm(rebased);
      setSshServers(rebased.ssh_servers ?? []);
      setLlmProviders(rebased.llm_providers ?? []);
    }
  }, [settings, defaultWorkspace]);

  useEffect(() => {
    const unlisten = listen<string>("settings_save_warning", event => setSaveWarning(event.payload));
    return () => { void unlisten.then(stop => stop()); };
  }, []);

  useEffect(() => {
    const key = (form.harmony_api_key ?? "").trim();
    if (form.provider !== "harmony" || !key) {
      setEmbeddingModelsLoading(false);
      setEmbeddingModelsError(null);
      setHarvisModelOptions([]);
      return;
    }
    let cancelled = false;
    setEmbeddingModelsLoading(true);
    setEmbeddingModelsError(null);
    const timer = window.setTimeout(() => {
      settingsApi.fetchModels("harmony", key, HARMONY_API_BASE)
        .then((models) => {
          if (cancelled) return;
          setHarvisModelOptions(models);
          setForm((prev) => ({
            ...prev,
            memory_embedding_model: selectedEmbeddingModel(prev.memory_embedding_model ?? "", models),
          }));
        })
        .catch((error) => {
          if (!cancelled) setEmbeddingModelsError(String(error));
        })
        .finally(() => {
          if (!cancelled) setEmbeddingModelsLoading(false);
        });
    }, 400);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [form.provider, form.harmony_api_key]);

  // Refresh gateway status on mount and whenever settings change (catches post-restart state)
  useEffect(() => {
    gatewayApi.list().then((r) => setGatewayStatus(r.channels)).catch(() => setGatewayStatus([]));
  }, [settings]);

  useEffect(() => {
    const unlisten = listen<{ channels: ChannelInfo[] }>("gateway_channels_updated", (event) => {
      setGatewayStatus(event.payload.channels ?? []);
    });
    return () => { unlisten.then((fn) => fn()); };
  }, []);

  const initializePrimaryChannel = useCallback(async (channel: PrimaryChannelId) => {
    setPrimaryChannelSetupBusy((previous) => ({ ...previous, [channel]: true }));
    try {
      const result = await primaryChannelApi.initialize(channel);
      setPrimaryChannelSetup((previous) => ({ ...previous, [channel]: result }));
      const gateway = await gatewayApi.list();
      setGatewayStatus(gateway.channels);
      return result;
    } finally {
      setPrimaryChannelSetupBusy((previous) => ({ ...previous, [channel]: false }));
    }
  }, []);

  const refreshCapabilityStatus = useCallback(async (platform: EnterprisePlatformId) => {
    try {
      const status = await enterpriseCapabilityApi.status(platform);
      setCapabilityStatus((prev) => ({ ...prev, [platform]: status }));
    } catch (e) {
      setCapabilityMsg((prev) => ({ ...prev, [platform]: t("settings.enterpriseCapabilityStatusFailed", { error: String(e) }) }));
    }
  }, [t]);

  useEffect(() => {
    (["feishu", "wecom", "dingtalk"] as EnterprisePlatformId[]).forEach((platform) => {
      refreshCapabilityStatus(platform);
    });
  }, [refreshCapabilityStatus, settings]);

  const handleGatewayConnect = async () => {
    setGatewayConnecting(true);
    setGatewayMsg(null);
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(t("settings.channelTimeout"))), 20000)
    );
    try {
      const r = await Promise.race([gatewayApi.connect(), timeout]);
      setGatewayStatus(r.channels);
      setGatewayMsg(t("settings.channelConnected"));
    } catch (e) {
      setGatewayMsg(t("settings.channelFailed", { error: String(e) }));
    } finally {
      setGatewayConnecting(false);
    }
  };

  const handleEnableCapability = async (platform: EnterprisePlatformId) => {
    setCapabilityLoading((prev) => ({ ...prev, [platform]: true }));
    setCapabilityMsg((prev) => ({ ...prev, [platform]: null }));
    setCapabilityTest((prev) => ({ ...prev, [platform]: null }));
    try {
      const status = await enterpriseCapabilityApi.enable(platform);
      setCapabilityStatus((prev) => ({ ...prev, [platform]: status }));
      setCapabilityMsg((prev) => ({ ...prev, [platform]: t("settings.enterpriseCapabilityEnabled") }));
    } catch (e) {
      setCapabilityMsg((prev) => ({ ...prev, [platform]: t("settings.enterpriseCapabilityEnableFailed", { error: String(e) }) }));
    } finally {
      setCapabilityLoading((prev) => ({ ...prev, [platform]: false }));
    }
  };

  const handleTestCapability = async (platform: EnterprisePlatformId) => {
    setCapabilityTesting((prev) => ({ ...prev, [platform]: true }));
    setCapabilityMsg((prev) => ({ ...prev, [platform]: null }));
    try {
      const result = await enterpriseCapabilityApi.test(platform);
      setCapabilityStatus((prev) => ({ ...prev, [platform]: result.status }));
      setCapabilityTest((prev) => ({ ...prev, [platform]: result }));
      setCapabilityMsg((prev) => ({ ...prev, [platform]: result.success
        ? platform === "wecom"
          ? t("settings.wecomEnterpriseTestSuccess")
          : t("settings.enterpriseCapabilityTestSuccess", { count: result.tools.length })
        : t("settings.enterpriseCapabilityTestFailed", { error: result.error ?? "unknown" })
      }));
    } catch (e) {
      setCapabilityMsg((prev) => ({ ...prev, [platform]: t("settings.enterpriseCapabilityTestFailed", { error: String(e) }) }));
    } finally {
      setCapabilityTesting((prev) => ({ ...prev, [platform]: false }));
    }
  };

  const handleGatewayDisconnect = async () => {
    setGatewayDisconnecting(true);
    setGatewayMsg(null);
    try {
      await gatewayApi.disconnect();
      setGatewayStatus([]);
      setGatewayMsg(t("settings.channelDisconnected"));
    } catch (e) {
      setGatewayMsg(t("settings.channelDisconnectFailed", { error: String(e) }));
    } finally {
      setGatewayDisconnecting(false);
    }
  };

  const handleCheckRuntimes = useCallback(async () => {
    setRuntimesLoading(true);
    setSystemDependenciesLoading(true);
    setPrivilegeElevationLoading(true);
    setSystemDependencyActionError(null);
    try {
      const [items, deps, privilegeChecks] = await Promise.all([
        systemApi.checkRuntimes(),
        systemApi.checkSystemDependencies(),
        systemApi.checkPrivilegeElevation(),
      ]);
      setRuntimes(items);
      setSystemDependencies(deps);
      setPrivilegeElevationChecks(privilegeChecks);
    } catch {
      // ignore
    } finally {
      setRuntimesLoading(false);
      setSystemDependenciesLoading(false);
      setPrivilegeElevationLoading(false);
    }
  }, []);

  const handleRunDependencyAction = useCallback(async (
    item: { key: string; name: string; action: SystemDependencyItem["action"] },
  ) => {
    if (!item.action) return;
    setSystemDependencyActionKey(item.key);
    setSystemDependencyActionError(null);
    try {
      await systemApi.runSystemDependencyAction(item.key);
    } catch (e) {
      setSystemDependencyActionError(t("settings.systemDepActionFailed", {
        name: item.name,
        error: String(e),
      }));
    } finally {
      setSystemDependencyActionKey(null);
    }
  }, [t]);

  const dependencyActionLabel = useCallback((item: { action: SystemDependencyItem["action"] }) => {
    if (!item.action) return null;
    switch (item.action.kind) {
      case "install_command":
        return t("settings.systemDepActionInstall");
      case "open_url":
        return t("settings.systemDepActionDownload");
      case "open_settings":
        return t("settings.systemDepActionOpenSettings");
      default:
        return t("settings.systemDepActionOpen");
    }
  }, [t]);

  const handleSelectRuntimePath = useCallback(async (runtimeKey: string, runtimeName: string) => {
    setRuntimesSettingKey(runtimeKey);
    try {
      const exeFilter = runtimeName === "Node.js" || runtimeName === "npm"
        ? [{ name: "Executable", extensions: ["exe", "cmd", "bat", "*"] }]
        : [{ name: "Executable", extensions: ["exe", "*"] }];
      const selected = await openFileDialog({ multiple: false, filters: exeFilter });
      if (!selected) return;
      const items = await systemApi.setRuntimePath(runtimeKey, selected as string);
      setRuntimes(items);
    } catch {
      // ignore
    } finally {
      setRuntimesSettingKey(null);
    }
  }, []);

  const statusBadge = (s: ChannelInfo["status"]) => {
    if (s === "Connected") return <span style={{ color: "#28a745", fontWeight: 600 }}>● {t("common.connected")}</span>;
    if (s === "Connecting") return <span style={{ color: "#ffc107", fontWeight: 600 }}>● {t("common.connecting")}</span>;
    if (s === "Disconnected") return <span style={{ color: "var(--text-muted)" }}>● {t("common.disconnected")}</span>;
    if (typeof s === "object" && "Error" in s) return <span style={{ color: "#dc3545" }}>● {t("common.error")}: {s.Error}</span>;
    return null;
  };

  const renderPrimaryChannelSetup = (channel: PrimaryChannelId) => {
    const setup = primaryChannelSetup[channel];
    if (!setup) return null;
    const isHealthy = setup.state === "connected";
    return (
      <div
        style={{
          marginTop: 10,
          padding: "9px 10px",
          borderRadius: 6,
          fontSize: 12,
          lineHeight: 1.55,
          background: isHealthy ? "rgba(40, 167, 69, 0.1)" : "rgba(201, 168, 76, 0.1)",
          color: isHealthy ? "var(--success, #16803c)" : "var(--text-secondary)",
        }}
      >
        <strong>{primaryChannelStatusLabel(setup)}</strong>
        {setup.nextAction && <div style={{ marginTop: 3 }}>{setup.nextAction}</div>}
        {setup.diagnostic && (
          <details style={{ marginTop: 5 }}>
            <summary style={{ cursor: "pointer" }}>查看初始化诊断</summary>
            <pre style={{ margin: "5px 0 0", whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{setup.diagnostic}</pre>
          </details>
        )}
      </div>
    );
  };

  const handleSave = async () => {
    const submitted = draftRef.current;
    // workspace_root is always required — fill with default if blank
    if (!(submitted.workspace_root ?? "").trim()) {
      if (defaultWorkspace) {
        update("workspace_root", defaultWorkspace);
      } else {
        setSaveError(t("settings.workspaceRootRequired"));
        return;
      }
    }
    const micro = Number(submitted.compaction_micro_percent ?? 60);
    const auto = Number(submitted.compaction_auto_percent ?? 80);
    const full = Number(submitted.compaction_full_percent ?? 95);
    if (!(micro >= 0 && micro < auto && auto < full && full < 100)) {
      setSaveError(t("settings.compactionThresholdOrderError"));
      return;
    }
    const capabilityError = mainChatSettingsError(baseline.current, submitted);
    if (capabilityError) {
      setSaveError(capabilityError);
      return;
    }
    setSaving(true);
    setSaveError(null);
    setSaveWarning(null);
    try {
      const normalizeModelSelection = (model: string | undefined, enabled: string[] | undefined) => {
        const enabledModels = uniqStrings(enabled ?? []);
        const defaultModel = (model ?? "").trim() || enabledModels[0] || "";
        return {
          model: defaultModel,
          enabled_models: defaultModel ? uniqStrings([defaultModel, ...enabledModels]) : enabledModels,
        };
      };
      const globalModels = normalizeModelSelection(submitted.model, submitted.enabled_models);
      const rawPatch = buildSettingsPatch(baseline.current, submitted);
      const normalized = {
        ...submitted,
        model: globalModels.model,
        enabled_models: globalModels.enabled_models,
        compaction_micro_percent: micro,
        compaction_auto_percent: auto,
        compaction_full_percent: full,
        max_tool_result_tokens: Math.max(1000, Number(submitted.max_tool_result_tokens) || 8000),
        summary_model: (submitted.summary_model ?? "").trim() || null,
        ssh_servers: submitted.ssh_servers,
        llm_providers: (submitted.llm_providers ?? []).map((p) => {
          const providerModels = normalizeModelSelection(p.model, p.enabled_models);
          return {
            ...p,
            model: providerModels.model,
            enabled_models: providerModels.enabled_models,
          };
        }),
      };
      // Normalize changed fields only, so unrelated sections and new credentials stay untouched.
      const patch = Object.fromEntries(Object.entries(rawPatch).map(([key, value]) => [
        key, value === null || key === "ssh_servers" || key === "llm_providers"
          ? value : normalized[key as keyof typeof normalized],
      ]));
      if ("model" in rawPatch || "enabled_models" in rawPatch) Object.assign(patch, globalModels);
      if (Array.isArray(patch.llm_providers)) {
        patch.llm_providers = patch.llm_providers.map(provider => ({
          ...provider,
          ...normalizeModelSelection(provider.model, provider.enabled_models),
        }));
      }
      const updated = await settingsApi.save(patch as Partial<SettingsData>);
      const pending = changedSettingsFields(submitted, draftRef.current);
      const nextForm = { ...DEFAULT_SETTINGS, ...updated, ...pending };
      baseline.current = { ...DEFAULT_SETTINGS, ...updated };
      setForm(nextForm);
      setSshServers(nextForm.ssh_servers ?? []);
      setLlmProviders(nextForm.llm_providers ?? []);
      if (settings && ([
        "workspace_root",
        "allow_outside_workspace",
        "confirm_shell_commands",
        "confirm_file_writes",
        "confirm_mcp_tool_calls",
      ] as const).some((key) => settings[key] !== updated[key])) {
        setRestartRequired(true);
      }
      dispatch(settingsActions.setSettings(updated));
      dispatch(settingsActions.setConfigured(updated.is_configured ?? !!(updated.anthropic_api_key || updated.openai_api_key || updated.deepseek_api_key || updated.qwen_api_key || updated.siliconflow_api_key || updated.harmony_api_key)));
      const syncUser = readRememberedMarketingUser();
      if (syncUser?.approvalStatus === "active" && localStorage.getItem(`workbuddy.accountSettingsSyncEnabled.${syncUser.id}`) === "true") {
        // The initial login prompt establishes the local encrypted data key.
        // Later changes are backed up best-effort and never block saving local settings.
        void accountSettingsSyncApi.backup(syncUser.id).catch((error) => {
          console.warn("Unable to refresh account settings backup", error);
        });
      }
      try {
        const primaryChannels: PrimaryChannelId[] = [];
        if (updated.wecom_enabled && updated.wecom_bot_id.trim() && updated.wecom_bot_secret.trim()) {
          primaryChannels.push("wecom");
        }
        if (updated.wechat_enabled && updated.wechat_bot_token.trim()) {
          primaryChannels.push("wechat");
        }
        if (primaryChannels.length > 0) {
          for (const channel of primaryChannels) {
            await initializePrimaryChannel(channel);
          }
        } else {
          const gateway = await gatewayApi.connect();
          setGatewayStatus(gateway.channels);
        }
        setGatewayMsg(t("settings.channelConnected"));
      } catch (gatewayError) {
        setGatewayMsg(t("settings.channelFailed", { error: String(gatewayError) }));
      }
      // 立即切换语言
      if (updated.language) setLanguage(updated.language as "zh" | "en");
      (["feishu", "wecom", "dingtalk"] as EnterprisePlatformId[]).forEach((platform) => {
        refreshCapabilityStatus(platform);
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setSaveError(t("settings.failedSave", { error: String(e) }));
    } finally {
      setSaving(false);
    }
  };

  const reloadSettingsAfterCloudRestore = useCallback(async () => {
    const updated = await settingsApi.get();
    baseline.current = { ...DEFAULT_SETTINGS, ...updated };
    setForm({ ...DEFAULT_SETTINGS, ...updated });
    setSshServers(updated.ssh_servers ?? []);
    setLlmProviders(updated.llm_providers ?? []);
    dispatch(settingsActions.setSettings(updated));
    dispatch(settingsActions.setConfigured(updated.is_configured ?? !!(
      updated.anthropic_api_key
      || updated.openai_api_key
      || updated.deepseek_api_key
      || updated.qwen_api_key
      || updated.siliconflow_api_key
      || updated.harmony_api_key
    )));
    if (updated.language) setLanguage(updated.language as "zh" | "en");
  }, [dispatch]);

  const update = <K extends keyof SettingsData>(key: K, value: SettingsData[K]) => {
    draftRef.current = { ...draftRef.current, [key]: value };
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const providerOptions = (selected?: string) => <>
    {LLM_PROVIDER_OPTIONS.map(p => {
      const capability = mainChatCapability(p.id);
      return <option key={p.id} value={p.id} disabled={!capability.selectable} title={capability.message}>
        {IS_MACOS ? t(p.labelKey) : `${p.icon} ${t(p.labelKey)}`}
      </option>;
    })}
    {selected && !LLM_PROVIDER_OPTIONS.some(p => p.id === selected) && (
      <option value={selected} disabled title={mainChatCapability(selected).message}>{selected}</option>
    )}
  </>;

  const globalProviderMeta = providerMeta(form.provider);
  const globalApiKey = String((form as any)[globalProviderMeta.keyField] ?? "");
  const globalBaseUrl = form.provider === "custom"
    ? (form.custom_base_url ?? "")
    : globalProviderMeta.baseUrl;
  const globalModelOptions = uniqStrings([
    form.model,
    ...(form.provider === "deepseek" ? ["deepseek-flash", "deepseek-v4-pro"] : []),
    ...(form.enabled_models ?? []),
    ...(form.available_models ?? []),
  ]);
  const embeddingItems = embeddingModelItems(form.memory_embedding_model ?? "", harvisModelOptions);

  const handleFetchGlobalModels = async () => {
    setGlobalModelLoading(true);
    setGlobalModelError(null);
    try {
      const models = await settingsApi.fetchModels(form.provider || "harmony", globalApiKey, globalBaseUrl);
      const ids = models.map((m: ProviderModelInfo) => m.id);
      setForm((prev) => ({
        ...prev,
        available_models: ids,
        enabled_models: uniqStrings([...(prev.enabled_models ?? []), ...ids.slice(0, 1)]),
        model: prev.model || ids[0] || "",
      }));
      setHarvisModelOptions(models);
      if (form.provider === "harmony") {
        setForm((prev) => ({
          ...prev,
          memory_embedding_model: selectedEmbeddingModel(prev.memory_embedding_model ?? "", models),
        }));
      }
    } catch (e) {
      setGlobalModelError(String(e));
    } finally {
      setGlobalModelLoading(false);
    }
  };

  const toggleGlobalModel = (model: string) => {
    setForm((prev) => {
      const current = prev.enabled_models ?? [];
      const enabled = current.includes(model)
        ? current.filter((m) => m !== model)
        : [...current, model];
      const nextEnabled = uniqStrings(enabled.length ? enabled : [model]);
      return {
        ...prev,
        enabled_models: nextEnabled,
        model: nextEnabled.includes(prev.model) ? prev.model : nextEnabled[0] || model,
      };
    });
  };

  const llmProviderMeta = providerMeta(llmEditForm.provider);
  const llmProviderBaseUrl = llmEditForm.provider === "custom"
    ? (llmEditForm.base_url ?? "")
    : llmProviderMeta.baseUrl;
  const llmModelOptions = uniqStrings([
    llmEditForm.model,
    ...(llmEditForm.enabled_models ?? []),
    ...(llmEditForm.available_models ?? []),
  ]);

  const handleFetchNamedModels = async () => {
    setNamedModelLoading(true);
    setNamedModelError(null);
    try {
      const models = await settingsApi.fetchModels(llmEditForm.provider || "harmony", llmEditForm.api_key, llmProviderBaseUrl);
      const ids = models.map((m: ProviderModelInfo) => m.id);
      setLlmEditForm((prev) => ({
        ...prev,
        available_models: ids,
        enabled_models: uniqStrings([...(prev.enabled_models ?? []), ...ids.slice(0, 1)]),
        model: prev.model || ids[0] || "",
      }));
    } catch (e) {
      setNamedModelError(String(e));
    } finally {
      setNamedModelLoading(false);
    }
  };

  const toggleNamedModel = (model: string) => {
    setLlmEditForm((prev) => {
      const current = prev.enabled_models ?? [];
      const enabled = current.includes(model)
        ? current.filter((m) => m !== model)
        : [...current, model];
      const nextEnabled = uniqStrings(enabled.length ? enabled : [model]);
      return {
        ...prev,
        enabled_models: nextEnabled,
        model: nextEnabled.includes(prev.model) ? prev.model : nextEnabled[0] || model,
      };
    });
  };

  const capabilityStatusMessage = (platform: EnterprisePlatformId, status?: EnterpriseCapabilityStatus | null) => {
    if (!status) return t("settings.enterpriseCapabilityLoading");
    if (!status.configured) {
      return platform === "dingtalk"
        ? t("settings.dingtalkMcpUrlMissing")
        : t("settings.enterpriseCapabilityStatusNeedsConfig");
    }
    if (platform === "wecom") {
      return status.enabled
        ? t("settings.enterpriseCapabilityStatusActive")
        : t("settings.wecomEnterpriseStatusReady");
    }
    if (!status.mcp_configured) return t("settings.enterpriseCapabilityStatusReadyToEnable");
    if (!status.mcp_enabled) return t("settings.enterpriseCapabilityStatusDisabled");
    return t("settings.enterpriseCapabilityStatusActive");
  };

  const capabilityDiagnostics = (platform: EnterprisePlatformId, test?: EnterpriseCapabilityTestResult | null) => {
    if (!test) return [];
    let fallback: string;
    if (test.success) {
      if (platform === "wecom") fallback = t("settings.wecomEnterpriseTestSuccessHint");
      else if (platform === "dingtalk") fallback = t("settings.dingtalkEnterpriseTestSuccessHint");
      else fallback = t("settings.feishuEnterpriseTestSuccessHint");
    } else if (platform === "wecom") fallback = t("settings.wecomEnterpriseTestFailedHint");
    else if (platform === "dingtalk") fallback = t("settings.dingtalkEnterpriseTestFailedHint");
    else fallback = t("settings.feishuEnterpriseTestFailedHint");

    return preferEnterpriseCapabilityDiagnostics(test.diagnostics, fallback);
  };

  const capabilityMissingCredentialsMessage = (platform: EnterprisePlatformId, status: EnterpriseCapabilityStatus) => {
    if (!status.missing_credentials.length) return null;
    if (platform === "wecom") return t("settings.wecomEnterpriseMissingCreds");
    if (platform === "dingtalk") return t("settings.dingtalkMcpUrlMissing");
    if (platform === "feishu") return t("settings.feishuEnterpriseMissingCreds");
    return t("settings.enterpriseCapabilityMissingCreds", { fields: status.missing_credentials.join(", ") });
  };

  const renderEnterpriseCapabilityPanel = (
    platform: EnterprisePlatformId,
    title: string,
    description: string,
    options: { showOpenTools?: boolean; showEnable?: boolean } = {}
  ) => {
    const status = capabilityStatus[platform];
    const loading = !!capabilityLoading[platform];
    const testing = !!capabilityTesting[platform];
    const test = capabilityTest[platform];
    const msg = capabilityMsg[platform];
    const diagnostics = capabilityDiagnostics(platform, test);
    const showEnable = options.showEnable !== false;
    return (
      <>
        <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, marginTop: 12, marginBottom: 4 }}>
          {t("settings.imCapabilityLabel")}
        </div>
        <div style={{ padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)" }}>{title}</div>
              <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 0", lineHeight: 1.6 }}>{description}</p>
            </div>
            <span style={{
              fontSize: 11,
              padding: "2px 8px",
              borderRadius: 999,
              color: status?.enabled ? "#28a745" : status?.configured ? "#ffc107" : "#dc3545",
              background: "rgba(255,255,255,0.04)",
              whiteSpace: "nowrap",
            }}>
              {status?.enabled
                ? t("settings.enterpriseCapabilityStatusEnabled")
                : status?.configured
                  ? t("settings.enterpriseCapabilityStatusReady")
                  : t("settings.enterpriseCapabilityStatusMissing")}
            </span>
          </div>
          <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "8px 0 0", lineHeight: 1.6 }}>
            {capabilityStatusMessage(platform, status)}
          </p>
          {status?.missing_credentials.length ? (
            <p style={{ fontSize: 12, color: "#dc3545", margin: "6px 0 0", lineHeight: 1.5 }}>
              {capabilityMissingCredentialsMessage(platform, status)}
            </p>
          ) : null}
          {msg && (
            <div style={{
              marginTop: 8,
              fontSize: 12,
              lineHeight: 1.5,
              padding: "6px 8px",
              borderRadius: 6,
              color: test?.success ? "#28a745" : msg.includes("失败") || msg.toLowerCase().includes("failed") ? "#dc3545" : "var(--text-primary)",
              background: test?.success ? "rgba(40,167,69,0.12)" : "rgba(255,255,255,0.04)",
            }}>
              {msg}
            </div>
          )}
          {diagnostics.length ? (
            <ul style={{ margin: "8px 0 0 18px", padding: 0, fontSize: 12, color: "var(--text-muted)", lineHeight: 1.6 }}>
              {diagnostics.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          ) : null}
          {test?.tools?.length ? (
            <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "8px 0 0", lineHeight: 1.5 }}>
              {t("settings.enterpriseCapabilityToolsPreview", {
                count: test.tools.length,
                tools: test.tools.slice(0, 5).map(tool => tool.name).join(", "),
              })}
            </p>
          ) : null}
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
            {showEnable && (
              <button className="btn btn-secondary" type="button" onClick={() => handleEnableCapability(platform)} disabled={loading || !status?.configured}>
                {loading ? t("common.loading") : t("settings.enterpriseCapabilityEnable")}
              </button>
            )}
            <button className="btn btn-secondary" type="button" onClick={() => handleTestCapability(platform)} disabled={testing || !status?.configured}>
              {testing ? t("settings.enterpriseCapabilityTesting") : t("settings.enterpriseCapabilityTest")}
            </button>
            {options.showOpenTools && onOpenTools && (
              <button className="btn btn-secondary" type="button" onClick={onOpenTools}>
                {t("settings.enterpriseCapabilityOpenTools")}
              </button>
            )}
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">{IS_MACOS ? <Settings2 size={19} strokeWidth={1.8} aria-hidden="true" /> : "⚙️"} {t("settings.title")}</h1>
        <div className="page-header-actions">
          <button type="button" className="btn-header btn-header-primary" onClick={handleSave} disabled={saving}>
            {saved ? t("settings.saved") : saving ? t("settings.saving") : t("settings.saveChanges")}
          </button>
        </div>
      </div>
      {saveError && (
        <div role="alert" style={{ margin: "0 0 12px 0", padding: "8px 14px", background: "rgba(220,53,69,0.15)", borderLeft: "3px solid #dc3545", color: "#ff6b6b", fontSize: "0.85rem", display: "flex", justifyContent: "space-between" }}>
          <span>{saveError}</span>
          <button onClick={() => setSaveError(null)} style={{ background: "none", border: "none", color: "#ff6b6b", cursor: "pointer" }}>✕</button>
        </div>
      )}
      {saveWarning && <div className="settings-error" role="status">{saveWarning}</div>}

      <div className="page-body settings-page-body">
        <div className="settings-layout">
          <SettingsNavigation
            activeSection={activeSection}
            initialSection={initialSection}
            onSectionChange={setActiveSection}
          />
          <div className="settings-content">
        <section
          id="settings-section-account-cloud"
          className="settings-section-anchor"
          aria-labelledby="settings-heading-account-cloud"
          hidden={activeSection !== "account-cloud"}
        >
          <h2 id="settings-heading-account-cloud" className="settings-section-heading">
            {SETTINGS_SECTIONS[0].label}
          </h2>
          <AccountSettingsSyncPanel
            user={readRememberedMarketingUser()}
            onSettingsApplied={reloadSettingsAfterCloudRestore}
          />
        </section>

        {/* AI Provider */}
        <section id="settings-section-model-api" className="settings-section-anchor" aria-labelledby="settings-heading-model-api" hidden={activeSection !== "model-api"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-model-api" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.aiProvider")}
          </h2>

          <div className="form-group">
            <label className="label">{t("settings.provider")}</label>
            <select className="input" aria-describedby="main-provider-capability" value={form.provider ?? "harmony"} onChange={(e) => {
              const next = e.target.value as LlmProviderId;
              const meta = providerMeta(next);
              setForm((prev) => ({
                ...prev,
                provider: next,
                model: next === "deepseek" ? "deepseek-flash"
                  : prev.provider === "deepseek" ? meta.placeholder : prev.model || meta.placeholder,
                enabled_models: prev.enabled_models ?? [],
                available_models: prev.available_models ?? [],
                custom_base_url: next === "custom" ? prev.custom_base_url : prev.custom_base_url,
              }));
            }}>
              {providerOptions(form.provider)}
            </select>
            <p id="main-provider-capability" className="field-hint">{mainChatCapability(form.provider ?? "harmony").message}</p>
          </div>

          <div className="form-group">
            <label className="label">{t("settings.defaultModel")}</label>
            <div style={{ display: "flex", gap: 8 }}>
              <select
                className="input"
                style={{ flex: 1 }}
                value={form.model ?? ""}
                onChange={(e) => {
                  const next = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    model: next,
                    enabled_models: uniqStrings([...(prev.enabled_models ?? []), next]),
                  }));
                }}
              >
                <option value="">{globalProviderMeta.placeholder || t("settings.modelPlaceholder")}</option>
                {globalModelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <button
                type="button"
                className="btn"
                style={{ border: "1px solid var(--border)", whiteSpace: "nowrap" }}
                onClick={handleFetchGlobalModels}
                disabled={globalModelLoading}
              >
                {globalModelLoading ? "..." : t("settings.fetchModels")}
              </button>
            </div>
            {globalModelError && <p className="field-hint" style={{ color: "var(--color-error, #ef4444)" }}>{globalModelError}</p>}
            {globalModelOptions.length > 0 && (
              <div style={{ marginTop: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)", maxHeight: 180, overflow: "auto" }}>
                <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>{t("settings.enabledModels")}</div>
                <div style={{ display: "grid", gap: 6 }}>
                  {globalModelOptions.map((m) => (
                    <label key={m} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-primary)" }}>
                      <input
                        type="checkbox"
                        checked={(form.enabled_models ?? []).includes(m)}
                        onChange={() => toggleGlobalModel(m)}
                      />
                      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{m}</span>
                      <input
                        type="radio"
                        name="global-default-model"
                        checked={form.model === m}
                        onChange={() => setForm((prev) => ({ ...prev, model: m, enabled_models: uniqStrings([...(prev.enabled_models ?? []), m]) }))}
                      />
                      <span style={{ color: "var(--text-muted)" }}>{t("settings.defaultModel")}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="form-group">
            <label className="label" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={!!form.vision_enabled}
                onChange={(e) => update("vision_enabled", e.target.checked)}
                style={{ width: 16, height: 16, cursor: "pointer" }}
              />
              {t("settings.visionEnabled")}
            </label>
            <p className="field-hint" style={{ marginTop: 4 }}>{t("settings.visionEnabledHint")}</p>
          </div>

          {/* Vision Model Section */}
          <div style={{ marginTop: 20, padding: "14px 16px", border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--bg-secondary)" }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", marginBottom: 12 }}>
              {t("settings.visionModelSection")}
            </div>

            <div className="form-group" style={{ marginBottom: 10 }}>
              <label className="label" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 4 }}>
                <input
                  type="checkbox"
                  checked={!!form.vision_use_main_llm}
                  onChange={(e) => update("vision_use_main_llm", e.target.checked)}
                  style={{ width: 16, height: 16, cursor: "pointer" }}
                />
                {t("settings.visionUseMainLlm")}
              </label>
              <p className="field-hint" style={{ marginTop: 2, fontSize: 11 }}>{t("settings.visionUseMainLlmHint")}</p>
            </div>

            {!form.vision_use_main_llm && (
              <>
                <div className="form-group">
                  <label className="label">{t("settings.visionProvider")}</label>
                  <select className="input" value={form.vision_provider || "harmony"} onChange={(e) => update("vision_provider", e.target.value)}>
                    <option value="anthropic">{t("settings.providerAnthropic")}</option>
                    <option value="openai">{t("settings.providerOpenai")}</option>
                    <option value="deepseek">{t("settings.providerDeepseek")}</option>
                    <option value="qwen">{t("settings.providerQwen")}</option>
                    <option value="minimax">{t("settings.providerMinimax")}</option>
                    <option value="zhipu">{t("settings.providerZhipu")}</option>
                    <option value="kimi">{t("settings.providerKimi")}</option>
                    <option value="siliconflow">{t("settings.providerSiliconflow")}</option>
                    <option value="harmony">{t("settings.providerHarmony")}</option>
                    <option value="custom">{t("settings.providerCustom")}</option>
                  </select>
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.visionModel")}</label>
                  <input className="input" value={form.vision_model ?? ""} onChange={(e) => update("vision_model", e.target.value)}
                    placeholder={t("settings.visionModelPlaceholder")}
                  />
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.visionApiKey")}</label>
                  <input className="input" type={showKeys ? "text" : "password"} value={form.vision_api_key ?? ""}
                    onChange={(e) => update("vision_api_key", e.target.value)} placeholder="sk-..." />
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.visionBaseUrl")}</label>
                  <input className="input" value={form.vision_base_url ?? ""} onChange={(e) => update("vision_base_url", e.target.value)}
                    placeholder="https://api.openai.com/v1" />
                </div>
              </>
            )}

            {/* Status badge */}
            <div style={{ marginTop: 8, fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{
                width: 8, height: 8, borderRadius: "50%",
                background: (form.vision_use_main_llm && form.vision_enabled) || (!form.vision_use_main_llm && form.vision_provider && form.vision_model && form.vision_api_key)
                  ? "#4ade80" : "#f87171"
              }} />
              <span style={{ color: (form.vision_use_main_llm && form.vision_enabled) || (!form.vision_use_main_llm && form.vision_provider && form.vision_model && form.vision_api_key)
                ? "#4ade80" : "#f87171" }}>
                {(form.vision_use_main_llm && form.vision_enabled) || (!form.vision_use_main_llm && form.vision_provider && form.vision_model && form.vision_api_key)
                  ? t("settings.visionStatusOk") : t("settings.visionStatusMissing")}
              </span>
            </div>
          </div>

          <div className="form-group">
            <label className="label" style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={!!form.enable_streaming}
                onChange={(e) => update("enable_streaming", e.target.checked)}
                style={{ width: 16, height: 16, cursor: "pointer" }}
              />
              {t("settings.enableStreaming")}
            </label>
            <p className="field-hint" style={{ marginTop: 4 }}>{t("settings.enableStreamingHint")}</p>
          </div>

          {form.provider === "anthropic" && (
            <div className="form-group">
              <label className="label">{t("settings.anthropicKey")}</label>
              <div style={{ position: "relative" }}>
                <input className="input" type={showKeys ? "text" : "password"} value={form.anthropic_api_key ?? ""}
                  onChange={(e) => update("anthropic_api_key", e.target.value)} placeholder="sk-ant-..." style={{ paddingRight: 80 }} />
                <button style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", fontSize: 12 }}
                  onClick={() => setShowKeys(!showKeys)}>{showKeys ? t("common.hide") : t("common.show")}</button>
              </div>
            </div>
          )}

          {form.provider === "openai" && (
            <div className="form-group">
              <label className="label">{t("settings.openaiKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.openai_api_key ?? ""}
                onChange={(e) => update("openai_api_key", e.target.value)} placeholder="sk-..." />
            </div>
          )}

          {form.provider === "deepseek" && (
            <div className="form-group">
              <label className="label">{t("settings.deepseekKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.deepseek_api_key ?? ""}
                onChange={(e) => update("deepseek_api_key", e.target.value)} placeholder="sk-..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                <a href="https://platform.deepseek.com" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.deepseekKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "qwen" && (
            <div className="form-group">
              <label className="label">{t("settings.qwenKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.qwen_api_key ?? ""}
                onChange={(e) => update("qwen_api_key", e.target.value)} placeholder="sk-..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>https://dashscope.aliyuncs.com/compatible-mode/v1</code>
                {" · "}<a href="https://bailian.console.aliyun.com" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.qwenKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "minimax" && (
            <div className="form-group">
              <label className="label">{t("settings.minimaxKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.minimax_api_key ?? ""}
                onChange={(e) => update("minimax_api_key", e.target.value)} placeholder="eyJ..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>https://api.minimax.io/v1</code>
                {" · "}<a href="https://platform.minimax.io" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.minimaxKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "zhipu" && (
            <div className="form-group">
              <label className="label">{t("settings.zhipuKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.zhipu_api_key ?? ""}
                onChange={(e) => update("zhipu_api_key", e.target.value)} placeholder="API Key..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>https://api.z.ai/api/paas/v4</code>
                {" · "}<a href="https://z.ai" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.zhipuKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "kimi" && (
            <div className="form-group">
              <label className="label">{t("settings.kimiKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.kimi_api_key ?? ""}
                onChange={(e) => update("kimi_api_key", e.target.value)} placeholder="sk-..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>https://api.moonshot.cn/v1</code>
                {" · "}<a href="https://platform.moonshot.cn" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.kimiKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "siliconflow" && (
            <div className="form-group">
              <label className="label">{t("settings.siliconflowKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.siliconflow_api_key ?? ""}
                onChange={(e) => update("siliconflow_api_key", e.target.value)} placeholder="sk-..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>https://api.siliconflow.cn/v1</code>
                {" · "}<a href="https://cloud.siliconflow.cn" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.siliconflowKeyHelp")}</a>
              </p>
            </div>
          )}

          {form.provider === "harmony" && (
            <div className="form-group">
              <label className="label">{t("settings.harmonyKey")}</label>
              <input className="input" type={showKeys ? "text" : "password"} value={form.harmony_api_key ?? ""}
                onChange={(e) => update("harmony_api_key", e.target.value)} placeholder="sk-..." />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                Base URL: <code>{HARMONY_API_BASE}</code>
                {" · "}<a href="https://portal.harmonywatch.cn/workspace?tab=console" target="_blank" rel="noreferrer" style={{ color: "var(--accent)" }}>{t("settings.harmonyKeyHelp")}</a>
              </p>
              <label className="label">记忆向量模型（可选）</label>
              <AppDropdown
                menuId="memory-embedding-model"
                triggerLabel={embeddingItems.find((item) => item.selected)?.label ?? "不使用向量模型"}
                triggerTitle="记忆向量模型（可选）"
                items={embeddingItems}
                open={embeddingMenuOpen}
                onOpenChange={setEmbeddingMenuOpen}
                onSelect={(id) => update("memory_embedding_model", id)}
                variant="form"
              />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {embeddingModelsLoading ? "正在获取可用向量模型…" : embeddingModelsError ? "模型列表暂不可用，请检查 Harmony Key 后重试。" : "留空时使用本地关键词检索。"}
              </p>
            </div>
          )}

          {form.provider === "harmony" && (
            <div className="form-group">
              <label className="label">Harvis 创作模型</label>
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                选择后，Harvis 创作将使用当前 Harmony 账号的个人 API Key 调用对应模型。
              </p>
              {(["image", "video", "music", "tts"] as const).map((kind) => {
                const field = ({
                  image: "harvis_image_model",
                  video: "harvis_video_model",
                  music: "harvis_music_model",
                  tts: "harvis_tts_model",
                } as const)[kind];
                const label = { image: "生图", video: "视频", music: "音乐", tts: "TTS" }[kind];
                const options = harvisModelOptions.filter((m) => m.kind === kind);
                return (
                  <div key={kind} style={{ marginTop: 8 }}>
                    <label className="label" style={{ fontSize: 13 }}>{label}</label>
                    <select className="input" value={(form as any)[field] ?? ""} onChange={(e) => update(field, e.target.value)}>
                      <option value="">请选择模型</option>
                      {options.map((m) => (
                        <option key={m.id} value={m.id}>{m.label || m.id}</option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          )}

          {form.provider === "custom" && (
            <>
              <div className="form-group">
                <label className="label">{t("settings.customApiKey")}</label>
                <input className="input" type={showKeys ? "text" : "password"} value={form.openai_api_key ?? ""}
                  onChange={(e) => update("openai_api_key", e.target.value)} placeholder="API Key" />
                <p className="field-hint" style={{ marginTop: 4 }}>{t("settings.customApiKeyHint")}</p>
              </div>
              <div className="form-group">
                <label className="label">{t("settings.customBaseUrl")}</label>
                <input className="input" value={form.custom_base_url ?? ""} onChange={(e) => update("custom_base_url", e.target.value)}
                  placeholder={t("settings.customBaseUrlPlaceholder")} />
              </div>
            </>
          )}

          <div className="form-group">
            <label className="label">{t("settings.maxTokens")}</label>
            <input className="input" type="number" value={form.max_tokens ?? 8192} onChange={(e) => update("max_tokens", parseInt(e.target.value))} min={256} max={65536} />
            <span className="hint">{t("settings.maxTokensHint")}</span>
          </div>
          <div className="form-group">
            <label className="label">{t("settings.contextWindow")}</label>
            <input
              className="input"
              type="number"
              value={form.context_window ?? 0}
              onChange={(e) => update("context_window", parseInt(e.target.value) || 0)}
              min={0}
              max={2000000}
              step={1000}
            />
            <span className="hint">{t("settings.contextWindowHint")}</span>
          </div>

          {/* Named LLM Providers — lives inside AI Provider section */}
          <div style={{ marginTop: 24, paddingTop: 20, borderTop: "1px solid var(--border)" }}>
            <div style={{ fontWeight: 600, fontSize: 13, color: "var(--text-primary)", marginBottom: 6 }}>
              {IS_MACOS ? <KeyRound size={14} strokeWidth={1.8} aria-hidden="true" /> : "🔑"} {t("settings.namedLlmTitle")}
            </div>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>
              {t("settings.namedLlmDesc")}
            </p>

            {llmProviders.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                {llmProviders.map((p, idx) => (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
                    <span style={{ fontSize: 16 }}>{IS_MACOS ? <KeyRound size={16} strokeWidth={1.8} aria-hidden="true" /> : "🔑"}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                        {p.label || p.id}
                        <span style={{ fontWeight: 400, color: "var(--text-muted)", fontSize: 11, marginLeft: 8 }}>[{p.id}]</span>
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                        {p.provider} · {p.model || t("settings.namedLlmNoModel")}
                        {p.base_url ? ` · ${p.base_url}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button className="btn" style={{ fontSize: 11, padding: "3px 10px", border: "1px solid var(--border)" }}
                        onClick={() => { setLlmEditIdx(idx); setLlmEditForm({ ...p, api_key: "" }); setLlmShowKey(false); }}>
                        {t("settings.namedLlmEdit")}
                      </button>
                      <button className="btn" style={{ fontSize: 11, padding: "3px 10px", border: "1px solid #dc3545", color: "#dc3545" }}
                        onClick={() => setLlmProviders(prev => prev.filter((_, i) => i !== idx))}>
                        {t("settings.namedLlmDelete")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {llmEditIdx !== null ? (
              <div style={{ padding: 16, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
                <div style={{ fontWeight: 600, marginBottom: 12, fontSize: 13 }}>
                  {llmEditIdx === -1 ? t("settings.namedLlmAddTitle") : t("settings.namedLlmEditTitle")}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.namedLlmIdLabel")}</label>
                    <input className="input" value={llmEditForm.id} onChange={e => setLlmEditForm(f => ({ ...f, id: e.target.value }))}
                      placeholder="my-gpt4" disabled={llmEditIdx !== -1} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.namedLlmLabelLabel")}</label>
                    <input className="input" value={llmEditForm.label} onChange={e => setLlmEditForm(f => ({ ...f, label: e.target.value }))}
                      placeholder={t("settings.namedLlmLabelPlaceholder")} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.namedLlmProviderTypeLabel")}</label>
                    <select className="input" aria-describedby="named-provider-capability" value={llmEditForm.provider} onChange={e => {
                      const next = e.target.value;
                      const meta = providerMeta(next);
                      setLlmEditForm(f => ({ ...f, provider: next, model: f.model || meta.placeholder }));
                    }}>
                      {providerOptions(llmEditForm.provider)}
                    </select>
                    <p id="named-provider-capability" className="field-hint">{mainChatCapability(llmEditForm.provider).message}</p>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.defaultModel")}</label>
                    <select className="input" value={llmEditForm.model} onChange={e => {
                      const next = e.target.value;
                      setLlmEditForm(f => ({ ...f, model: next, enabled_models: uniqStrings([...(f.enabled_models ?? []), next]) }));
                    }}>
                      <option value="">{llmProviderMeta.placeholder}</option>
                      {llmModelOptions.map((m) => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0, gridColumn: "1 / -1" }}>
                    <label className="label">
                      API Key
                      {llmEditIdx !== -1 && <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 6 }}>{t("settings.namedLlmApiKeyKeepHint")}</span>}
                    </label>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input className="input" style={{ flex: 1 }} type={llmShowKey ? "text" : "password"}
                        value={llmEditForm.api_key} onChange={e => setLlmEditForm(f => ({ ...f, api_key: e.target.value }))}
                        placeholder={llmEditIdx !== -1 ? t("settings.namedLlmApiKeyKeepPlaceholder") : "sk-..."} />
                      <button className="btn" style={{ padding: "0 10px", border: "1px solid var(--border)" }}
                        onClick={() => setLlmShowKey(v => !v)}>
                        {llmShowKey ? "🙈" : "👁️"}
                      </button>
                    </div>
                  </div>
                  {llmEditForm.provider === "custom" && (
                    <div className="form-group" style={{ marginBottom: 0, gridColumn: "1 / -1" }}>
                      <label className="label">Base URL *</label>
                      <input className="input" value={llmEditForm.base_url} onChange={e => setLlmEditForm(f => ({ ...f, base_url: e.target.value }))}
                        placeholder="https://api.example.com/v1" />
                    </div>
                  )}
                  <div className="form-group" style={{ marginBottom: 0, gridColumn: "1 / -1" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <button
                        type="button"
                        className="btn"
                        style={{ border: "1px solid var(--border)", fontSize: 12 }}
                        onClick={handleFetchNamedModels}
                        disabled={namedModelLoading}
                      >
                        {namedModelLoading ? "..." : t("settings.fetchModels")}
                      </button>
                      {namedModelError && <span role="alert" style={{ color: "var(--color-error, #ef4444)", fontSize: 12 }}>{namedModelError}</span>}
                    </div>
                    {llmModelOptions.length > 0 && (
                      <div style={{ padding: 10, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-primary)", maxHeight: 180, overflow: "auto" }}>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>{t("settings.enabledModels")}</div>
                        <div style={{ display: "grid", gap: 6 }}>
                          {llmModelOptions.map((m) => (
                            <label key={m} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-primary)" }}>
                              <input
                                type="checkbox"
                                checked={(llmEditForm.enabled_models ?? []).includes(m)}
                                onChange={() => toggleNamedModel(m)}
                              />
                              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{m}</span>
                              <input
                                type="radio"
                                name="named-default-model"
                                checked={llmEditForm.model === m}
                                onChange={() => setLlmEditForm((f) => ({ ...f, model: m, enabled_models: uniqStrings([...(f.enabled_models ?? []), m]) }))}
                              />
                              <span style={{ color: "var(--text-muted)" }}>{t("settings.defaultModel")}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.namedLlmMaxTokensLabel")}</label>
                    <input className="input" type="number" value={llmEditForm.max_tokens}
                      onChange={e => setLlmEditForm(f => ({ ...f, max_tokens: parseInt(e.target.value) || 0 }))} />
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                  <button className="btn btn-primary" style={{ fontSize: 12 }}
                    onClick={() => {
                      if (!llmEditForm.id.trim() || !llmEditForm.model.trim()) return;
                      const nextProvider = {
                        ...llmEditForm,
                        id: llmEditForm.id.trim(),
                        api_key: llmEditForm.api_key || (llmEditIdx >= 0 ? llmProviders[llmEditIdx]?.api_key : "") || "",
                        enabled_models: uniqStrings([...(llmEditForm.enabled_models ?? []), llmEditForm.model]),
                      };
                      const error = mainChatSelectionError(llmEditIdx >= 0 ? llmProviders[llmEditIdx] : undefined, nextProvider);
                      if (error) {
                        setNamedModelError(error);
                        return;
                      }
                      setNamedModelError(null);
                      if (llmEditIdx === -1) {
                        if (llmProviders.some(p => p.id === nextProvider.id)) return;
                        setLlmProviders(prev => [...prev, nextProvider]);
                      } else {
                        setLlmProviders(prev => prev.map((p, i) => i === llmEditIdx ? nextProvider : p));
                      }
                      setLlmEditIdx(null);
                    }}>
                    {t("common.save")}
                  </button>
                  <button className="btn" style={{ fontSize: 12, border: "1px solid var(--border)" }}
                    onClick={() => setLlmEditIdx(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <button className="btn" style={{ fontSize: 12, padding: "6px 14px", border: "1px solid var(--border)" }}
                onClick={() => { setLlmEditIdx(-1); setLlmEditForm(EMPTY_LLM_PROVIDER); setLlmShowKey(false); }}>
                {t("settings.namedLlmAddBtn")}
              </button>
            )}
          </div>
        </section>

        {/* Workspace */}
        <section id="settings-section-workspace-security" className="settings-section-anchor" aria-labelledby="settings-heading-workspace-security" hidden={activeSection !== "workspace-security"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-workspace-security" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.workspace")}
          </h2>
          <div className="form-group">
            <label className="label">{t("settings.workspaceRoot")} <span style={{ color: "var(--color-error, #ef4444)", marginLeft: 2 }}>*</span></label>
            <input
              className="input"
              value={form.workspace_root ?? ""}
              onChange={(e) => update("workspace_root", e.target.value)}
              placeholder={defaultWorkspace || t("settings.workspaceRootPlaceholder")}
              style={!(form.workspace_root ?? "").trim()
                ? { borderColor: "var(--color-warning, #f59e0b)" }
                : undefined}
            />
            {!(form.workspace_root ?? "").trim() && (
              <p style={{ fontSize: 12, color: "var(--color-warning, #f59e0b)", marginTop: 4 }}>
                {t("settings.workspaceRootRequired")}
              </p>
            )}
            {(form.workspace_root ?? "").trim() && (
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {form.allow_outside_workspace
                  ? t("settings.workspaceRootHelpOutside")
                  : t("settings.workspaceRootHelp")}
              </p>
            )}
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, padding: 14, borderRadius: 8, border: "1px solid rgba(201,168,76,0.48)", background: "rgba(201,168,76,0.08)", boxShadow: "0 1px 0 rgba(201,168,76,0.08)" }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.allowOutsideWorkspace")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 2 }}>{t("settings.allowOutsideWorkspaceDesc")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 8, lineHeight: 1.6 }}>
                {t("settings.workspaceSafetyGuide")}
              </div>
              {form.allow_outside_workspace && (
                <div style={{ fontSize: 12, color: "var(--color-warning, #f59e0b)", marginTop: 6, padding: "6px 10px", background: "rgba(245,158,11,0.08)", borderRadius: 6, border: "1px solid rgba(245,158,11,0.3)" }}>
                  {t("settings.allowOutsideWorkspaceWarning")}
                </div>
              )}
            </div>
            <input
              type="checkbox"
              checked={form.allow_outside_workspace ?? false}
              onChange={(e) => update("allow_outside_workspace", e.target.checked)}
              style={{ marginTop: 2, flexShrink: 0 }}
            />
          </div>
        </section>

        {/* Security */}
        <section id="settings-section-security" className="settings-section-anchor" aria-labelledby="settings-heading-security" hidden={activeSection !== "workspace-security"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-security" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.security")}
          </h2>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.confirmShell")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.confirmShellDesc")}</div>
            </div>
            <input type="checkbox" checked={form.confirm_shell_commands ?? false} onChange={(e) => update("confirm_shell_commands", e.target.checked)} />
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.confirmFileWrite")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.confirmFileWriteDesc")}</div>
            </div>
            <input type="checkbox" checked={form.confirm_file_writes ?? true} onChange={(e) => update("confirm_file_writes", e.target.checked)} />
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.confirmMcpToolCalls")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.confirmMcpToolCallsDesc")}</div>
            </div>
            <input type="checkbox" checked={form.confirm_mcp_tool_calls ?? true} onChange={(e) => update("confirm_mcp_tool_calls", e.target.checked)} />
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.browserHeadless")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.browserHeadlessDesc")}</div>
            </div>
            <input type="checkbox" checked={form.browser_headless ?? true} onChange={(e) => update("browser_headless", e.target.checked)} />
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.allowMultipleInstances")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                {t("settings.allowMultipleInstancesDesc")}
              </div>
            </div>
            <input type="checkbox" checked={form.allow_multiple_instances ?? false} onChange={(e) => update("allow_multiple_instances", e.target.checked)} />
          </div>
          <div className="form-group" style={{ padding: 14, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-secondary)" }}>
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.6, color: "var(--text-secondary)" }}>
              {t("settings.securityRestartHint")}
            </p>
            {restartRequired && (
              <button type="button" className="btn btn-primary" style={{ marginTop: 10 }} onClick={() => void windowApi.restartApp().catch((error) => setSaveError(String(error)))}>
                {t("settings.restartClient")}
              </button>
            )}
          </div>
        </section>

        {/* Agent Config */}
        <section id="settings-section-agent-skills" className="settings-section-anchor" aria-labelledby="settings-heading-agent-skills" hidden={activeSection !== "agent-skills"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-agent-skills" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.agentConfig")}
          </h2>
          <div className="form-group">
            <label className="label">{t("settings.maxIterations")}</label>
            <input
              className="input"
              type="number"
              min={10}
              max={200}
              value={form.max_iterations ?? 50}
              onChange={(e) => update("max_iterations", Math.min(200, Math.max(10, Number(e.target.value))))}
            />
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{t("settings.maxIterationsDesc")}</p>
          </div>
          <div className="form-group">
            <label className="label">{t("settings.autoCompactThreshold")}</label>
            <input
              className="input"
              type="number"
              min={0}
              max={10000000}
              value={form.auto_compact_input_tokens_threshold ?? 200000}
              onChange={(e) =>
                update(
                  "auto_compact_input_tokens_threshold",
                  Math.max(0, Number(e.target.value) || 0)
                )
              }
            />
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
              {t("settings.autoCompactThresholdDesc")}
            </p>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: 12,
              padding: 14,
              border: "1px solid var(--border)",
              borderRadius: 10,
              background: "var(--bg-secondary)",
              marginBottom: 12,
            }}
          >
            <div style={{ gridColumn: "1 / -1", marginBottom: 4 }}>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>
                {t("settings.compactionTiers")}
              </div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)", marginTop: 4 }}>
                {t("settings.compactionTiersDesc")}
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="label">{t("settings.compactionMicroPct")}</label>
              <input
                className="input"
                type="number"
                min={0}
                max={99}
                value={form.compaction_micro_percent ?? 60}
                onChange={(e) =>
                  update("compaction_micro_percent", Math.min(99, Math.max(0, Number(e.target.value) || 0)))
                }
              />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="label">{t("settings.compactionAutoPct")}</label>
              <input
                className="input"
                type="number"
                min={1}
                max={99}
                value={form.compaction_auto_percent ?? 80}
                onChange={(e) =>
                  update("compaction_auto_percent", Math.min(99, Math.max(1, Number(e.target.value) || 1)))
                }
              />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="label">{t("settings.compactionFullPct")}</label>
              <input
                className="input"
                type="number"
                min={1}
                max={99}
                value={form.compaction_full_percent ?? 95}
                onChange={(e) =>
                  update("compaction_full_percent", Math.min(99, Math.max(1, Number(e.target.value) || 1)))
                }
              />
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="form-group">
              <label className="label">{t("settings.maxToolResultTokens")}</label>
              <input
                className="input"
                type="number"
                min={1000}
                max={200000}
                value={form.max_tool_result_tokens ?? 8000}
                onChange={(e) =>
                  update("max_tool_result_tokens", Math.max(1000, Number(e.target.value) || 1000))
                }
              />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {t("settings.maxToolResultTokensDesc")}
              </p>
            </div>
            <div className="form-group">
              <label className="label">{t("settings.summaryModel")}</label>
              <input
                className="input"
                value={form.summary_model ?? ""}
                onChange={(e) => update("summary_model", e.target.value)}
                placeholder={t("settings.summaryModelPlaceholder")}
              />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                {t("settings.summaryModelDesc")}
              </p>
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="form-group">
              <label className="label">{t("settings.llmReadTimeout")}</label>
              <input
                className="input"
                type="number"
                min={30}
                max={600}
                value={form.llm_read_timeout_secs ?? 120}
                onChange={(e) => update("llm_read_timeout_secs", Math.min(600, Math.max(30, Number(e.target.value))))}
              />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{t("settings.llmReadTimeoutDesc")}</p>
            </div>
            <div className="form-group">
              <label className="label">{t("settings.koiTimeout")}</label>
              <input
                className="input"
                type="number"
                min={60}
                max={7200}
                value={form.koi_timeout_secs ?? 600}
                onChange={(e) => update("koi_timeout_secs", Math.min(7200, Math.max(60, Number(e.target.value))))}
              />
              <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{t("settings.koiTimeoutDesc")}</p>
            </div>
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.enableProjectInstructions")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.enableProjectInstructionsDesc")}</div>
            </div>
            <input
              type="checkbox"
              checked={form.enable_project_instructions ?? true}
              onChange={(e) => update("enable_project_instructions", e.target.checked)}
            />
          </div>
          <div className="form-group">
            <label className="label">{t("settings.projectInstructionBudget")}</label>
            <input
              className="input"
              type="number"
              min={512}
              max={200000}
              value={form.project_instruction_budget_chars ?? 8000}
              onChange={(e) =>
                update(
                  "project_instruction_budget_chars",
                  Math.max(512, Number(e.target.value) || 512)
                )
              }
            />
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
              {t("settings.projectInstructionBudgetDesc")}
            </p>
          </div>
          <div className="form-group">
            <label className="label">{t("settings.piscisPersonalPrompt")}</label>
            <textarea
              className="input"
              rows={6}
              value={form.xiaoheng_personal_prompt ?? ""}
              placeholder={t("settings.piscisPersonalPromptPlaceholder")}
              onChange={(e) => update("xiaoheng_personal_prompt", e.target.value)}
              style={{ resize: "vertical", fontFamily: "inherit", lineHeight: 1.5 }}
            />
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
              {t("settings.piscisPersonalPromptDesc")}
            </p>
          </div>
          <div className="form-group" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontWeight: 500, color: "var(--text-primary)" }}>{t("settings.heartbeatEnabled")}</div>
              <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>{t("settings.heartbeatEnabledDesc")}</div>
            </div>
            <input type="checkbox" checked={form.heartbeat_enabled ?? false} onChange={(e) => update("heartbeat_enabled", e.target.checked)} />
          </div>
          {form.heartbeat_enabled && (
            <>
              <div className="form-group">
                <label className="label">{t("settings.heartbeatInterval")}</label>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={1440}
                  value={form.heartbeat_interval_mins ?? 30}
                  onChange={(e) => update("heartbeat_interval_mins", Math.max(1, Number(e.target.value)))}
                />
              </div>
              <div className="form-group">
                <label className="label">{t("settings.heartbeatPrompt")}</label>
                <textarea
                  className="input"
                  rows={3}
                  value={form.heartbeat_prompt ?? ""}
                  placeholder={t("settings.heartbeatPromptPlaceholder")}
                  onChange={(e) => update("heartbeat_prompt", e.target.value)}
                  style={{ resize: "vertical", fontFamily: "inherit" }}
                />
              </div>
            </>
          )}
        </section>

        {/* Memory Management */}
        <section id="settings-section-memory" className="settings-section-anchor" aria-labelledby="settings-heading-memory" hidden={activeSection !== "memory"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-memory" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("memory.title")}
          </h2>
          {activeSection === "memory" && <Memory embedded hidePageHeader />}
        </section>

        {/* Interface */}
        <section id="settings-section-appearance" className="settings-section-anchor" aria-labelledby="settings-heading-appearance" hidden={activeSection !== "appearance"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-appearance" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 16, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.interface")}
          </h2>
          <div className="form-group">
            <label className="label">{t("settings.language")}</label>
            <select className="input" value={form.language ?? "zh"} onChange={(e) => update("language", e.target.value)}>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </div>

          <div className="form-group">
            <label className="label">{t("settings.fontScale")}</label>
            <select
              className="input"
              value={fontScale}
              onChange={(e) => {
                const next = Number(e.target.value) as FontScale;
                setFontScaleState(next);
                setFontScale(next);
              }}
            >
              {FONT_SCALE_OPTIONS.map((scale) => (
                <option key={scale} value={scale}>
                  {t(`settings.fontScale${String(scale).replace(".", "")}`)}
                </option>
              ))}
            </select>
            <p style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 6 }}>
              {t("settings.fontScaleHint")}
            </p>
          </div>

          <div className="form-group">
            <label className="label">{t("settings.theme")}</label>
            <div style={{ display: "flex", gap: 12, marginTop: 4 }}>
              {/* 紫罗兰主题卡片 */}
              <button
                onClick={(event) => setTheme("violet", event.detail ? event : undefined)}
                style={{
                  flex: 1,
                  padding: "14px 12px",
                  border: `2px solid ${theme === "violet" ? "#7c6af7" : "transparent"}`,
                  borderRadius: 10,
                  background: theme === "violet" ? "rgba(124,106,247,0.08)" : "#1a1a22",
                  cursor: "pointer",
                  transition: "all 0.2s",
                  outline: "none",
                  position: "relative",
                  overflow: "hidden",
                }}
              >
                {/* 色块预览 */}
                <div style={{ display: "flex", gap: 4, justifyContent: "center", marginBottom: 8 }}>
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#0f0f13", border: "1px solid #333345" }} />
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#7c6af7" }} />
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#9585ff" }} />
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, color: theme === "violet" ? "#9585ff" : "var(--text-secondary)" }}>
                  {t("settings.themeViolet")}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  {t("settings.themeVioletDesc")}
                </div>
                {theme === "violet" && (
                  <div style={{ position: "absolute", top: 6, right: 8, color: "#7c6af7", fontSize: 14, fontWeight: 700 }}>✓</div>
                )}
              </button>

              {/* 黑金主题卡片 */}
              <button
                onClick={(event) => setTheme("gold", event.detail ? event : undefined)}
                style={{
                  flex: 1,
                  padding: "14px 12px",
                  border: `2px solid ${theme === "gold" ? "#c9a84c" : "transparent"}`,
                  borderRadius: 10,
                  background: theme === "gold" ? "rgba(201,168,76,0.06)" : "#111110",
                  cursor: "pointer",
                  transition: "all 0.2s",
                  outline: "none",
                  position: "relative",
                  overflow: "hidden",
                }}
              >
                <div style={{ display: "flex", gap: 4, justifyContent: "center", marginBottom: 8 }}>
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#0a0a08", border: "1px solid #2a2820" }} />
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#c9a84c" }} />
                  <div style={{ width: 18, height: 18, borderRadius: "50%", background: "#dfc070" }} />
                </div>
                <div style={{ fontSize: 13, fontWeight: 600, color: theme === "gold" ? "#c9a84c" : "var(--text-secondary)" }}>
                  {t(portalEffectsEnabled() ? "settings.themePortalGold" : "settings.themeGold")}
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                  {t(portalEffectsEnabled() ? "settings.themePortalGoldDesc" : "settings.themeGoldDesc")}
                </div>
                {theme === "gold" && (
                  <div style={{ position: "absolute", top: 6, right: 8, color: "#c9a84c", fontSize: 14, fontWeight: 700 }}>✓</div>
                )}
              </button>
            </div>
          </div>
        </section>

        {/* IM Gateway */}
        <section id="settings-section-channels" className="settings-section-anchor" aria-labelledby="settings-heading-channels" hidden={activeSection !== "channels"} style={{ marginBottom: 32 }}>
          <h2 id="settings-heading-channels" style={{ fontSize: 15, fontWeight: 600, color: "var(--text-primary)", marginBottom: 4, paddingBottom: 8, borderBottom: "1px solid var(--border)" }}>
            {t("settings.imChannels")}
          </h2>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
            {t("settings.imChannelsDesc")}
          </p>
          <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 16, padding: "8px 10px", background: "var(--bg-secondary)", borderRadius: 6, lineHeight: 1.6 }}>
            {t("settings.imLayerExplain")}
          </p>

          <div style={{ marginBottom: 16, padding: "12px 14px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
            <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, cursor: "pointer" }}>
              <div>
                <div style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>{t("settings.imAutoMinimalMode")}</div>
                <div style={{ color: "var(--text-muted)", fontSize: 12, marginTop: 4, lineHeight: 1.5 }}>{t("settings.imAutoMinimalModeHint")}</div>
              </div>
              <input type="checkbox" checked={form.im_auto_minimal_mode ?? true} onChange={(e) => update("im_auto_minimal_mode", e.target.checked)} />
            </label>
          </div>

          <div className="form-group" style={{ marginBottom: 16, padding: "12px 14px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
            <label className="label" style={{ fontWeight: 600, fontSize: 13, marginBottom: 8, display: "block" }}>
              {t("settings.imMessageMode")}
            </label>
            <select
              className="input"
              value={form.im_message_mode ?? "queue"}
              onChange={(e) => update("im_message_mode", e.target.value)}
              style={{ width: "100%" }}
            >
              <option value="queue">{t("settings.imMessageModeQueue")}</option>
              <option value="cancel">{t("settings.imMessageModeCancel")}</option>
            </select>
            <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6, lineHeight: 1.5 }}>
              {t("settings.imMessageModeHint")}
            </p>
          </div>

          {gatewayStatus.length > 0 && (
            <div style={{ marginBottom: 16, padding: "8px 12px", background: "var(--bg-secondary)", borderRadius: 6, fontSize: 13 }}>
              {gatewayStatus.map((ch) => (
                <div key={ch.name} style={{ display: "flex", justifyContent: "space-between", padding: "2px 0" }}>
                  <span style={{ color: "var(--text-primary)", fontWeight: 500 }}>{ch.name}</span>
                  {statusBadge(ch.status)}
                </div>
              ))}
            </div>
          )}

          {gatewayMsg && (
            <div style={{ marginBottom: 12, padding: "6px 12px", background: gatewayMsg.includes("失败") || gatewayMsg.includes("failed") || gatewayMsg.includes("Failed") ? "rgba(220,53,69,0.12)" : "rgba(40,167,69,0.12)", borderRadius: 6, fontSize: 13, color: gatewayMsg.includes("失败") || gatewayMsg.includes("failed") || gatewayMsg.includes("Failed") ? "#ff6b6b" : "#28a745" }}>
              {gatewayMsg}
            </div>
          )}


          {/* WeChat (OpenClaw-compat) */}
          <div style={{ marginBottom: 20, padding: "14px 16px", border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: form.wechat_enabled ? 12 : 0 }}>
              <div>
                <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>{t("settings.wechat")}</span>
                <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: 8 }}>{t("settings.wechatDesc")}</span>
              </div>
              <input type="checkbox" checked={form.wechat_enabled} onChange={(e) => update("wechat_enabled", e.target.checked)} />
            </div>
            {form.wechat_enabled && (
              <>
                <div className="form-group">
                  <label className="label">{t("settings.wechatGatewayToken")} <span style={{ fontSize: 11, color: "var(--text-muted)" }}>({t("common.optional")})</span></label>
                  <input className="input" type={showKeys ? "text" : "password"} value={form.wechat_gateway_token} onChange={(e) => update("wechat_gateway_token", e.target.value)} placeholder="" />
                </div>
                <div className="form-group">
                  <label className="label">{t("settings.wechatGatewayPort")}</label>
                  <input className="input" type="number" value={form.wechat_gateway_port} onChange={(e) => update("wechat_gateway_port", parseInt(e.target.value) || 18789)} placeholder="18789" />
                </div>

                {/* Bind button and QR display */}
                <div style={{ marginTop: 12 }}>
                  <button
                    className="btn btn-secondary"
                    style={{ fontSize: 13 }}
                    disabled={wechatBindState === "loading"}
                    onClick={handleWechatBind}
                  >
                    {wechatBindState === "loading"
                      ? t("settings.wechatBindLoading")
                      : t("settings.wechatBindBtn")}
                  </button>

                  {(form.wechat_bot_token || form.wechat_bot_id) && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      title="清除微信凭据"
                      aria-label="清除微信凭据"
                      disabled={saving || wechatBindState === "loading"}
                      onClick={() => {
                        const cleared = { wechat_enabled: false, wechat_bot_token: "", wechat_bot_id: "", wechat_base_url: "" };
                        draftRef.current = { ...draftRef.current, ...cleared };
                        setForm(previous => ({ ...previous, ...cleared }));
                        setWechatBindState("idle");
                        setWechatQr(null);
                      }}
                    ><Trash2 size={16} /></button>
                  )}

                  {(wechatBindState === "scan" || wechatBindState === "scaned") && wechatQr && (
                    <div style={{ marginTop: 12, textAlign: "center" }}>
                      <p style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
                        {wechatBindState === "scaned"
                          ? t("settings.wechatScaned")
                          : t("settings.wechatBindScanPrompt")}
                      </p>
                      <img
                        src={wechatQr}
                        alt="WeChat QR"
                        style={{ width: 200, height: 200, border: "1px solid var(--border)", borderRadius: 8, opacity: wechatBindState === "scaned" ? 0.4 : 1 }}
                      />
                    </div>
                  )}

                  {wechatBindState === "success" && (
                    <p style={{ fontSize: 13, color: "var(--success, #22c55e)", marginTop: 8 }}>
                      ✓ {t("settings.wechatBindSuccess")}
                    </p>
                  )}

                  {wechatBindState === "error" && wechatBindError && (
                    <p style={{ fontSize: 12, color: "var(--error, #ef4444)", marginTop: 8, whiteSpace: "pre-line" }}>
                      {wechatBindError}
                    </p>
                  )}
                </div>

                <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "12px 0 0", whiteSpace: "pre-line" }}>{t("settings.wechatHelp")}</p>
                {renderPrimaryChannelSetup("wechat")}
              </>
            )}
          </div>

          {/* WeCom */}
          <div style={{ marginBottom: 20, padding: "14px 16px", border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: form.wecom_enabled ? 12 : 0 }}>
              <div>
                <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>{t("settings.wecom")}</span>
                <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: 8 }}>{t("settings.wecomDesc")}</span>
              </div>
              <input type="checkbox" checked={form.wecom_enabled} onChange={(e) => update("wecom_enabled", e.target.checked)} />
            </div>
            {form.wecom_enabled && (
              <>
                <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, marginTop: 4, marginBottom: 6 }}>
                  {t("settings.imCredsLabel")}
                </div>
                <div className="form-group">
                  <label className="label">{t("settings.wecomBotId")}</label>
                  <input className="input" value={form.wecom_bot_id ?? ""} onChange={(e) => update("wecom_bot_id", e.target.value)} placeholder="BOTID" />
                </div>
                <div className="form-group">
                  <label className="label">{t("settings.wecomBotSecret")}</label>
                  <input className="input" type={showKeys ? "text" : "password"} value={form.wecom_bot_secret ?? ""} onChange={(e) => update("wecom_bot_secret", e.target.value)} placeholder="SECRET" />
                </div>
                <div style={{ fontSize: 11, fontWeight: 600, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, marginTop: 12, marginBottom: 4 }}>
                  {t("settings.imChannelLabel")}
                </div>
                <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "4px 0 0", whiteSpace: "pre-line" }}>{t("settings.wecomHelp")}</p>
                {renderEnterpriseCapabilityPanel(
                  "wecom",
                  t("settings.wecomEnterpriseTitle"),
                  t("settings.wecomEnterpriseDesc"),
                  { showEnable: false }
                )}
                <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 8 }}>
                  <button
                    className="btn btn-secondary"
                    type="button"
                    disabled={primaryChannelSetupBusy.wecom}
                    onClick={() => void initializePrimaryChannel("wecom")}
                  >
                    {primaryChannelSetupBusy.wecom ? "正在初始化..." : "重新初始化企业微信"}
                  </button>
                  <span style={{ color: "var(--text-muted)", fontSize: 12 }}>保存 Bot 凭据后会自动执行。</span>
                </div>
                {renderPrimaryChannelSetup("wecom")}
              </>
            )}
          </div>


          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-primary" onClick={handleGatewayConnect} disabled={gatewayConnecting || gatewayDisconnecting}>
              {gatewayConnecting ? t("common.connecting") : t("settings.connectChannels")}
            </button>
            <button
              className="btn"
              onClick={handleGatewayDisconnect}
              disabled={
                gatewayDisconnecting ||
                gatewayConnecting ||
                !gatewayStatus.some((ch) => ch.status === "Connected" || ch.status === "Connecting")
              }
              style={{ border: "1px solid var(--border)" }}
            >
              {gatewayDisconnecting ? t("common.disconnecting") : t("settings.disconnectAll")}
            </button>
            <button className="btn" onClick={() => setShowKeys(!showKeys)} style={{ background: "none", border: "1px solid var(--border)", color: "var(--text-muted)", fontSize: 12 }}>
              {showKeys ? t("common.hideKeys") : t("common.showKeys")}
            </button>
          </div>
        </section>

        {/* ── Email ─────────────────────────────────────────────────────── */}
        <section id="settings-section-email" className="settings-section settings-section-anchor" aria-labelledby="settings-heading-email" hidden={activeSection !== "channels"}>
          <h3 id="settings-heading-email" className="settings-section-title">{t("settings.emailSection")}</h3>
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
            {t("settings.emailSectionDesc")}
          </p>

          <div style={{ padding: "14px 16px", border: "1px solid var(--border)", borderRadius: 8 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: form.email_enabled ? 16 : 0 }}>
              <div>
                <span style={{ fontWeight: 600, color: "var(--text-primary)" }}>{t("settings.emailEnabled")}</span>
                <span style={{ fontSize: 12, color: "var(--text-muted)", marginLeft: 8 }}>{t("settings.emailEnabledDesc")}</span>
              </div>
              <input type="checkbox" checked={form.email_enabled} onChange={(e) => update("email_enabled", e.target.checked)} />
            </div>

            {form.email_enabled && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8, marginBottom: 12 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.smtpHost")}</label>
                    <input className="input" value={form.smtp_host} onChange={(e) => update("smtp_host", e.target.value)} placeholder="smtp.gmail.com" />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0, width: 90 }}>
                    <label className="label">{t("settings.smtpPort")}</label>
                    <input className="input" type="number" value={form.smtp_port} onChange={(e) => update("smtp_port", parseInt(e.target.value) || 587)} placeholder="587" />
                  </div>
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.smtpUsername")}</label>
                  <input className="input" value={form.smtp_username} onChange={(e) => update("smtp_username", e.target.value)} placeholder="you@gmail.com" />
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.smtpPassword")}</label>
                  <input className="input" type={showKeys ? "text" : "password"} value={form.smtp_password} onChange={(e) => update("smtp_password", e.target.value)} placeholder={t("settings.smtpPasswordPlaceholder")} />
                  <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>{t("settings.smtpPasswordHelp")}</p>
                </div>

                <div className="form-group">
                  <label className="label">{t("settings.smtpFromName")} <span style={{ fontSize: 11, color: "var(--text-muted)" }}>({t("common.optional")})</span></label>
                  <input className="input" value={form.smtp_from_name} onChange={(e) => update("smtp_from_name", e.target.value)} placeholder="Xiaoheng Agent" />
                </div>

                <div style={{ borderTop: "1px solid var(--border)", margin: "12px 0" }} />

                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="label">{t("settings.imapHost")} <span style={{ fontSize: 11, color: "var(--text-muted)" }}>({t("common.optional")})</span></label>
                    <input className="input" value={form.imap_host} onChange={(e) => update("imap_host", e.target.value)} placeholder="imap.gmail.com" />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0, width: 90 }}>
                    <label className="label">{t("settings.imapPort")}</label>
                    <input className="input" type="number" value={form.imap_port} onChange={(e) => update("imap_port", parseInt(e.target.value) || 993)} placeholder="993" />
                  </div>
                </div>
                <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 6 }}>{t("settings.imapHelp")}</p>
              </>
            )}
          </div>
        </section>

        {/* ── SSH Servers ───────────────────────────────────────────────── */}
        <section id="settings-section-ssh-servers" className="settings-section settings-section-anchor" aria-labelledby="settings-heading-ssh-servers" hidden={activeSection !== "agent-skills"}>
          <h3 id="settings-heading-ssh-servers" className="settings-section-title">{t("settings.sshSection")}</h3>
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
            {t("settings.sshSectionDesc")}
          </p>

          {/* Server list */}
          {sshServers.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
              {sshServers.map((srv, idx) => (
                <div key={srv.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
                  <span style={{ fontSize: 16 }}>🖥️</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                      {srv.label || srv.id}
                      <span style={{ fontWeight: 400, color: "var(--text-muted)", fontSize: 11, marginLeft: 8 }}>
                        [{srv.id}]
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
                      {srv.username}@{srv.host}:{srv.port}
                      {" · "}
                      {srv.password ? t("settings.sshAuthPassword") : srv.private_key ? t("settings.sshAuthKey") : t("settings.sshAuthNone")}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button className="btn" style={{ fontSize: 11, padding: "3px 10px", border: "1px solid var(--border)" }}
                      onClick={() => { setSshEditIdx(idx); setSshEditForm({ ...srv, password: "", private_key: "" }); setSshShowPassword(false); }}>
                      {t("common.edit")}
                    </button>
                    <button className="btn" style={{ fontSize: 11, padding: "3px 10px", border: "1px solid #dc3545", color: "#dc3545" }}
                      onClick={() => setSshServers(prev => prev.filter((_, i) => i !== idx))}>
                      {t("common.delete")}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add / Edit form */}
          {sshEditIdx !== null ? (
            <div style={{ padding: 16, border: "1px solid var(--border)", borderRadius: 8, background: "var(--bg-secondary)" }}>
              <div style={{ fontWeight: 600, marginBottom: 12, fontSize: 13 }}>
                {sshEditIdx === -1 ? t("settings.sshAddServer") : t("settings.sshEditServer")}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">{t("settings.sshId")} *</label>
                  <input className="input" value={sshEditForm.id} onChange={e => setSshEditForm(f => ({ ...f, id: e.target.value }))} placeholder="prod" />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">{t("settings.sshLabel")}</label>
                  <input className="input" value={sshEditForm.label} onChange={e => setSshEditForm(f => ({ ...f, label: e.target.value }))} placeholder={t("settings.sshLabelPlaceholder")} />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">{t("settings.sshHost")} *</label>
                  <input className="input" value={sshEditForm.host} onChange={e => setSshEditForm(f => ({ ...f, host: e.target.value }))} placeholder="192.168.1.100" />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">{t("settings.sshPort")}</label>
                  <input className="input" type="number" value={sshEditForm.port} onChange={e => setSshEditForm(f => ({ ...f, port: parseInt(e.target.value) || 22 }))} />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">{t("settings.sshUsername")} *</label>
                  <input className="input" value={sshEditForm.username} onChange={e => setSshEditForm(f => ({ ...f, username: e.target.value }))} placeholder="root" />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="label">
                    {t("settings.sshPassword")}
                    <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 6 }}>{t("settings.sshPasswordHint")}</span>
                  </label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input className="input" style={{ flex: 1 }} type={sshShowPassword ? "text" : "password"} value={sshEditForm.password} onChange={e => setSshEditForm(f => ({ ...f, password: e.target.value }))} placeholder={sshEditIdx !== -1 ? t("settings.sshPasswordKeep") : ""} />
                    <button className="btn" style={{ padding: "0 10px", border: "1px solid var(--border)" }} onClick={() => setSshShowPassword(v => !v)}>
                      {sshShowPassword ? "🙈" : "👁️"}
                    </button>
                  </div>
                </div>
              </div>
              <div className="form-group" style={{ marginTop: 10, marginBottom: 0 }}>
                <label className="label">
                  {t("settings.sshPrivateKey")}
                  <span style={{ fontSize: 11, color: "var(--text-muted)", marginLeft: 6 }}>{t("settings.sshPrivateKeyHint")}</span>
                </label>
                <textarea className="input" rows={3} style={{ fontFamily: "monospace", fontSize: 11 }} value={sshEditForm.private_key} onChange={e => setSshEditForm(f => ({ ...f, private_key: e.target.value }))} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...&#10;-----END OPENSSH PRIVATE KEY-----" />
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
                <button className="btn btn-primary" style={{ fontSize: 12 }}
                  onClick={() => {
                    if (!sshEditForm.id.trim() || !sshEditForm.host.trim() || !sshEditForm.username.trim()) return;
                    if (sshEditIdx === -1) {
                      setSshServers(prev => [...prev, sshEditForm]);
                    } else {
                      setSshServers(prev => prev.map((s, i) => i === sshEditIdx ? sshEditForm : s));
                    }
                    setSshEditIdx(null);
                  }}>
                  {t("common.save")}
                </button>
                <button className="btn" style={{ fontSize: 12, border: "1px solid var(--border)" }} onClick={() => setSshEditIdx(null)}>
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          ) : (
            <button className="btn" style={{ fontSize: 12, padding: "6px 14px", border: "1px solid var(--border)" }}
              onClick={() => { setSshEditIdx(-1); setSshEditForm({ id: "", label: "", host: "", port: 22, username: "", password: "", private_key: "" }); setSshShowPassword(false); }}>
              + {t("settings.sshAddServer")}
            </button>
          )}
        </section>

        {/* ── Runtime Environment ───────────────────────────────────────── */}
        <section id="settings-section-system-diagnostics" className="settings-section settings-section-anchor" aria-labelledby="settings-heading-system-diagnostics" hidden={activeSection !== "system-diagnostics"}>
          {activeSection === "system-diagnostics" && <Diagnostics />}
          <h3 id="settings-heading-system-diagnostics" className="settings-section-title">{t("settings.runtimeSection")}</h3>
          <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
            {t("settings.runtimeSectionDesc")}
          </p>

          <button
            className="btn"
            onClick={handleCheckRuntimes}
            disabled={runtimesLoading}
            style={{ marginBottom: 16, border: "1px solid var(--border)", fontSize: 13 }}
          >
            {runtimesLoading ? t("common.loading") : t("settings.checkRuntimes")}
          </button>

          {runtimes.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {runtimes.map((item) => {
                // Keys must match what the backend uses in runtime_paths HashMap
                const runtimeKey = item.name === "Node.js" ? "node"
                  : item.name === "npm" ? "npm"
                  : item.name === "Python" ? "python"
                  : item.name === "pip" ? "pip"
                  : item.name === "Git" ? "git"
                  : item.name.toLowerCase();
                const isSetting = runtimesSettingKey === runtimeKey;
                return (
                  <div
                    key={item.name}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "10px 14px",
                      border: "1px solid var(--border)",
                      borderRadius: 8,
                      background: "var(--bg-secondary)",
                    }}
                  >
                    <span style={{ fontSize: 16, flexShrink: 0 }}>
                      {item.available ? "✅" : "❌"}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <span style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                          {item.name}
                        </span>
                        {item.available && item.version && (
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {item.version}
                          </span>
                        )}
                        {!item.available && (
                          <span style={{ fontSize: 11, color: "#dc3545" }}>
                            {t("settings.runtimeNotFound")}
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                        {item.hint}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        className="btn"
                        onClick={() => handleSelectRuntimePath(runtimeKey, item.name)}
                        disabled={isSetting}
                        title={t("settings.runtimeSelectPath")}
                        style={{ fontSize: 11, padding: "3px 10px", border: "1px solid var(--border)" }}
                      >
                        {isSetting ? "…" : t("settings.runtimeSelectPath")}
                      </button>
                      {!item.available && (
                        <button
                          className="btn btn-primary"
                          onClick={() => openUrl(item.download_url).catch(() => window.open(item.download_url, "_blank"))}
                          style={{ fontSize: 11, padding: "3px 10px" }}
                        >
                          {t("settings.runtimeDownload")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", marginBottom: 8 }}>
              {t("settings.systemDepsTitle")}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>
              {t("settings.systemDepsDesc")}
            </div>
            {systemDependencyActionError && (
              <div style={{ fontSize: 12, color: "#dc3545", marginBottom: 12 }}>
                {systemDependencyActionError}
              </div>
            )}

            {systemDependenciesLoading && systemDependencies.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("common.loading")}</div>
            ) : systemDependencies.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {systemDependencies.map((item) => {
                  const icon = item.status === "ok" ? "✅" : item.status === "missing" ? "❌" : "⚠️";
                  const badgeBg = item.status === "ok"
                    ? "rgba(40, 167, 69, 0.12)"
                    : item.status === "missing"
                      ? "rgba(220, 53, 69, 0.12)"
                      : "rgba(255, 193, 7, 0.12)";
                  const badgeColor = item.status === "ok"
                    ? "#28a745"
                    : item.status === "missing"
                      ? "#dc3545"
                      : "#b8860b";
                  const statusLabel = item.status === "ok"
                    ? t("settings.dependencyStatusOk")
                    : item.status === "missing"
                      ? t("settings.dependencyStatusMissing")
                      : t("settings.dependencyStatusWarning");
                  return (
                    <div
                      key={item.key}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        padding: "10px 14px",
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                        background: "var(--bg-secondary)",
                      }}
                    >
                      <span style={{ fontSize: 16, flexShrink: 0 }}>{icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                            {item.name}
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              padding: "2px 6px",
                              borderRadius: 999,
                              background: badgeBg,
                              color: badgeColor,
                              fontWeight: 700,
                              textTransform: "uppercase",
                            }}
                          >
                            {statusLabel}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {item.required ? t("settings.dependencyRequired") : t("settings.dependencyRecommended")}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {item.feature}
                          </span>
                        </div>
                        {item.details && (
                          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                            {item.details}
                          </div>
                        )}
                        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                          {item.hint}
                        </div>
                        {localizedDependencyRemediation(t, item) && !item.available && (
                          <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
                            {localizedDependencyRemediation(t, item)}
                          </div>
                        )}
                        {!item.available && item.action && (
                          <div style={{ marginTop: 8 }}>
                            <button
                              className="btn btn-primary"
                              onClick={() => handleRunDependencyAction(item)}
                              disabled={systemDependencyActionKey === item.key}
                              style={{ fontSize: 11, padding: "3px 10px" }}
                            >
                              {systemDependencyActionKey === item.key
                                ? t("common.loading")
                                : dependencyActionLabel(item)}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {t("settings.systemDepsHint")}
              </div>
            )}
          </div>

          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "var(--text-primary)", marginBottom: 8 }}>
              {t("settings.privElevationTitle")}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 12 }}>
              {t("settings.privElevationDesc")}
            </div>

            {privilegeElevationLoading && privilegeElevationChecks.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>{t("common.loading")}</div>
            ) : privilegeElevationChecks.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {privilegeElevationChecks.map((item) => {
                  const icon = item.status === "ok" ? "✅" : item.status === "missing" ? "❌" : "⚠️";
                  const badgeBg = item.status === "ok"
                    ? "rgba(40, 167, 69, 0.12)"
                    : item.status === "missing"
                      ? "rgba(220, 53, 69, 0.12)"
                      : "rgba(255, 193, 7, 0.12)";
                  const badgeColor = item.status === "ok"
                    ? "#28a745"
                    : item.status === "missing"
                      ? "#dc3545"
                      : "#b8860b";
                  const statusLabel = item.status === "ok"
                    ? t("settings.dependencyStatusOk")
                    : item.status === "missing"
                      ? t("settings.dependencyStatusMissing")
                      : t("settings.dependencyStatusWarning");
                  return (
                    <div
                      key={item.key}
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 10,
                        padding: "10px 14px",
                        border: "1px solid var(--border)",
                        borderRadius: 8,
                        background: "var(--bg-secondary)",
                      }}
                    >
                      <span style={{ fontSize: 16, flexShrink: 0 }}>{icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span style={{ fontWeight: 600, color: "var(--text-primary)", fontSize: 13 }}>
                            {item.name}
                          </span>
                          <span
                            style={{
                              fontSize: 10,
                              padding: "2px 6px",
                              borderRadius: 999,
                              background: badgeBg,
                              color: badgeColor,
                              fontWeight: 700,
                              textTransform: "uppercase",
                            }}
                          >
                            {statusLabel}
                          </span>
                          <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                            {item.required ? t("settings.dependencyRequired") : t("settings.dependencyRecommended")}
                          </span>
                        </div>
                        {item.details && (
                          <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
                            {item.details}
                          </div>
                        )}
                        <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 4 }}>
                          {item.hint}
                        </div>
                        {localizedPrivilegeElevationRemediation(t, item) && !item.available && (
                          <div style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 4 }}>
                            {localizedPrivilegeElevationRemediation(t, item)}
                          </div>
                        )}
                        {!item.available && item.action && (
                          <div style={{ marginTop: 8 }}>
                            <button
                              className="btn btn-primary"
                              onClick={() => handleRunDependencyAction(item)}
                              disabled={systemDependencyActionKey === item.key}
                              style={{ fontSize: 11, padding: "3px 10px" }}
                            >
                              {systemDependencyActionKey === item.key
                                ? t("common.loading")
                                : dependencyActionLabel(item)}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                {t("settings.privElevationHint")}
              </div>
            )}
          </div>

          <div className="settings-diagnostics" aria-label="系统诊断工具">
            <section id="settings-section-tools" className="settings-diagnostic-panel" aria-labelledby="settings-heading-tools">
              <h4 id="settings-heading-tools" className="settings-diagnostic-heading">工具管理</h4>
              <Tools embedded hidePageHeader />
            </section>
            <section id="settings-section-audit" className="settings-diagnostic-panel" aria-labelledby="settings-heading-audit">
              <h4 id="settings-heading-audit" className="settings-diagnostic-heading">操作日志</h4>
              <AuditLog embedded hidePageHeader />
            </section>
            <section id="settings-section-debug" className="settings-diagnostic-panel" aria-labelledby="settings-heading-debug">
              <h4 id="settings-heading-debug" className="settings-diagnostic-heading">调试面板</h4>
              <DebugPanel embedded hidePageHeader />
            </section>
          </div>
        </section>
          </div>
        </div>
      </div>
    </div>
  );
}
import { HARMONY_API_BASE } from "../../services/serviceUrls";
