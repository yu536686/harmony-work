/**
 * 执行步骤的展示投影：工具名、中文意图摘要、一行摘要、结果预览与敏感信息脱敏。
 *
 * 全部为纯函数，不读取全局状态。后端事件适配层已经做过一次脱敏，
 * 这里再做一次前端兜底，确保历史回放或外部事件不会泄漏密钥。
 */
import type { ExecutionPlanItem, ExecutionStep } from "./types";

export const MAX_RESULT_PREVIEW_CHARS = 4000;
export const MAX_STEP_SUMMARY_CHARS = 96;

const TOOL_DISPLAY_NAMES: Record<string, string> = {
  shell: "执行命令",
  powershell: "执行命令",
  browser: "操作浏览器",
  web_search: "搜索网页",
  harmony_web_search: "联网检索",
  web_fetch: "获取网页",
  file_read: "读取文件",
  file_write: "写入文件",
  screen_capture: "截取屏幕",
  harmony_cut: "剪辑媒体",
  office: "生成办公文档",
  document_artifact: "生成文档",
  spreadsheet_artifact: "生成表格",
  presentation_artifact: "生成演示文稿",
  artifact_render: "生成成果",
  plan_todo: "更新计划",
  update_plan: "更新任务规划",
  update_task_plan: "更新任务规划",
  browser_navigate: "打开网页",
  browser_take_screenshot: "截取页面视图",
  browser_click: "点击页面元素",
  browser_resize: "调整页面视口",
  browser_run_code_unsafe: "执行页面交互",
  view_image: "查看图片内容",
  apply_patch: "编辑文件",
  memory_search: "检索长期记忆",
  memory_append: "记录长期记忆",
  memory_update: "更新长期记忆",
  memory_delete: "删除长期记忆",
  ask_user: "等待你的确认",
  chat_ui: "交互卡片",
  harvis_image_generate: "Harvis 创作图片",
  harvis_music_generate: "Harvis 创作音乐",
  harvis_video_generate: "Harvis 创作视频",
  harvis_job_status: "查询 Harvis 创作进度",
  harvis_save_result: "保存 Harvis 创作成品",
};

const HARVIS_RUNNING_HEADLINES: Record<string, string> = {
  harvis_image_generate: "Harvis 正在创作图片",
  harvis_music_generate: "Harvis 正在创作音乐",
  harvis_video_generate: "Harvis 正在创作视频",
  harvis_job_status: "正在查询 Harvis 创作进度",
  harvis_save_result: "正在保存 Harvis 创作成品",
};

const HARVIS_CANVAS_LABELS: Record<string, string> = {
  television: "横屏",
  vertical: "竖屏",
  "store-poster": "门店海报",
  "phone-fullscreen": "手机全屏",
  custom: "自定义尺寸",
};

function unwrapToolArguments(input: unknown, fallbackSummary?: string): Record<string, unknown> | null {
  let obj: Record<string, unknown> | null = null;
  if (input && typeof input === "object" && !Array.isArray(input)) {
    obj = input as Record<string, unknown>;
  } else if (typeof input === "string" && input.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore non-JSON strings
    }
  }
  if (!obj && fallbackSummary && fallbackSummary.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(fallbackSummary);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore
    }
  }
  if (!obj) return null;
  const nested = obj["arguments"];
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return obj;
}

function summarizeHarvisDetail(name: string, input: unknown, fallbackSummary = ""): string {
  const args = unwrapToolArguments(input, fallbackSummary);
  if (!args) {
    return fallbackSummary && !fallbackSummary.trim().startsWith("{")
      ? truncatePreview(fallbackSummary, 52)
      : "";
  }
  const parts: string[] = [];
  if (name === "harvis_image_generate") {
    const hasRefs =
      (Array.isArray(args["reference_paths"]) && args["reference_paths"].length > 0) ||
      (Array.isArray(args["reference_urls"]) && args["reference_urls"].length > 0);
    if (hasRefs) parts.push("图生图");
    const preset = typeof args["canvas_preset"] === "string" ? HARVIS_CANVAS_LABELS[args["canvas_preset"]] : undefined;
    if (preset) parts.push(preset);
    if (typeof args["prompt"] === "string" && args["prompt"].trim()) {
      parts.push(args["prompt"].trim());
    }
  } else if (name === "harvis_music_generate") {
    if (typeof args["title"] === "string" && args["title"].trim()) {
      parts.push(args["title"].trim());
    }
    if (typeof args["prompt"] === "string" && args["prompt"].trim()) {
      parts.push(args["prompt"].trim());
    }
  } else if (name === "harvis_video_generate") {
    if (typeof args["prompt"] === "string" && args["prompt"].trim()) {
      parts.push(args["prompt"].trim());
    }
  } else if (typeof args["job_id"] === "string" && args["job_id"].trim()) {
    parts.push(args["job_id"].trim());
  }
  const joined = parts.join(" · ");
  return joined ? redactSensitiveText(truncatePreview(joined, 56)) : "";
}

/** 工具名 → 中文动作名；未知工具原样返回。 */
export function toolDisplayName(name: string): string {
  return TOOL_DISPLAY_NAMES[name] ?? name;
}

const AUTHORIZATION_PATTERN = /(authorization\s*[:=]\s*)(?:bearer\s+)?([^\s"',;]+)/gi;
const BEARER_PATTERN = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SENSITIVE_KEY_PATTERN =
  /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|token)\s*["']?\s*[:=]\s*["']?)([^\s"',;&)\]}]+)/gi;
const PROVIDER_KEY_PATTERN = /\b(?:sk|ghp|gho|ghs|xox[baprs])-[A-Za-z0-9._-]{8,}\b/g;

const REDACTED = "[已脱敏]";

/** 移除文本中的认证头、密钥键值对与常见供应商 Token。 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(AUTHORIZATION_PATTERN, `$1${REDACTED}`)
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(SENSITIVE_KEY_PATTERN, `$1${REDACTED}`)
    .replace(PROVIDER_KEY_PATTERN, REDACTED);
}

/** 按字符边界截断文本，超长时以省略号结尾。 */
export function truncatePreview(text: string, max: number = MAX_RESULT_PREVIEW_CHARS): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  // 不要把代理对切成两半
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end) + "…";
}

/** 把工具入参压缩成一行可扫描摘要。 */
export function summarizeToolInput(name: string, input: unknown): string {
  if (input === null || input === undefined) return "";
  if (typeof input !== "object") {
    return redactSensitiveText(truncatePreview(String(input), MAX_STEP_SUMMARY_CHARS));
  }

  const record = input as Record<string, unknown>;
  let raw: string;
  if (name === "browser") {
    const parts = [record["action"]];
    if (record["url"]) parts.push(String(record["url"]).slice(0, 60));
    else if (record["selector"]) parts.push(String(record["selector"]).slice(0, 40));
    raw = parts.filter(Boolean).join(" → ");
  } else if (name === "shell" || name === "powershell") {
    raw = String(record["command"] ?? "");
  } else if (name === "file_read" || name === "file_write") {
    raw = String(record["path"] ?? "");
  } else if (name === "web_search" || name === "harmony_web_search") {
    const argumentsRecord = record["arguments"];
    const args = argumentsRecord && typeof argumentsRecord === "object"
      ? argumentsRecord as Record<string, unknown>
      : record;
    raw = String(args["query"] ?? "");
  } else if (name === "web_fetch") {
    raw = String(record["url"] ?? "");
  } else if (name === "harmony_cut") {
    raw = [record["action"], record["media_dir"] ?? record["project_id"]].filter(Boolean).join(" ");
  } else if (name === "screen_capture") {
    raw = String(record["mode"] ?? "fullscreen");
  } else if (name.startsWith("harvis_")) {
    return summarizeHarvisDetail(name, input);
  } else {
    raw = Object.entries(record)
      .slice(0, 2)
      .map(([key, value]) => `${key}=${String(value).slice(0, 30)}`)
      .join(" ");
  }
  return redactSensitiveText(truncatePreview(raw, MAX_STEP_SUMMARY_CHARS));
}

/** 从工具结果中取第一行有意义的内容作为摘要。 */
export function summarizeToolResult(result: string): string {
  const firstLine =
    redactSensitiveText(result)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  return truncatePreview(firstLine, MAX_STEP_SUMMARY_CHARS);
}

/** 步骤状态 → 一行可读文案（不依赖颜色即可理解，规格 §10）。 */
export function describeStep(step: ExecutionStep): string {
  switch (step.state) {
    case "completed":
      return step.summary || `${toolDisplayName(step.name)} 已完成`;
    case "failed":
      return step.summary || "执行失败";
    case "cancelled":
      return step.summary || "已取消";
    case "awaiting_approval":
      return step.summary || "等待批准";
    case "running":
      return step.summary || "正在执行";
    case "pending":
    default:
      return "待处理";
  }
}

function extractRawCommand(input: unknown): string {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of ["command", "cmd", "script", "path", "query", "url"]) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  const nested = record["arguments"];
  if (nested && typeof nested === "object") {
    const nestedRec = nested as Record<string, unknown>;
    for (const key of ["query", "path", "file_path", "title", "url"]) {
      if (typeof nestedRec[key] === "string") return nestedRec[key] as string;
    }
  }
  return "";
}

const FILE_NAME_PATTERN =
  /([^\\/"'\s<>|*?]+\.(?:xlsx|xls|csv|docx|doc|pdf|pptx|ppt|zip|7z|rar|tar|gz|json|md|txt|png|jpg|jpeg|webp|mp4|py|ts|tsx|rs|html))/i;

function extractFileHint(text: string): string | undefined {
  const match = text.match(FILE_NAME_PATTERN);
  if (!match?.[1]) return undefined;
  const candidate = match[1].trim();
  if (!candidate || /^powershell\.exe$/i.test(candidate) || /^cmd\.exe$/i.test(candidate)) {
    return undefined;
  }
  return truncatePreview(candidate, 42);
}

function isNoisyOutputSummary(summary: string): boolean {
  const s = summary.trim();
  if (!s) return true;
  if (
    /^Traceback\s*\(/i.test(s) ||
    /^File\s+"/i.test(s) ||
    /powershell\.exe/i.test(s) ||
    /CategoryInfo|FullyQualifiedErrorId|RemoteException/i.test(s) ||
    /^FullName\s+Lengt/i.test(s) ||
    /^={3,}/.test(s) ||
    /^len=\d+/i.test(s) ||
    /^python\s*:/i.test(s) ||
    /^7z:/i.test(s) ||
    /使用"\d+"个参数调用/.test(s) ||
    /^-NoProfile|-Command|\$ErrorActionPreference/i.test(s)
  ) {
    return true;
  }
  return false;
}

function inferShellAction(command: string, summary: string, result: string): { action: string; hint?: string } {
  const cmd = command.trim();
  const combined = `${cmd}\n${summary}`;
  const fileHint = extractFileHint(cmd) ?? extractFileHint(summary) ?? extractFileHint(result);

  if (/\bpip\s+install\b|npm\s+install|pnpm\s+add|winget\s+install/i.test(cmd)) {
    return { action: "安装依赖组件" };
  }
  const isPureEnvProbe =
    /python\s+--version|where\.exe|Get-Command|__version__/i.test(cmd) ||
    (/python\s+-c\s+["']import\s+/i.test(cmd) && !fileHint && !/open\(|load_workbook|read_|PdfReader|Document\(/i.test(cmd));
  if (isPureEnvProbe) {
    return { action: "检查运行环境" };
  }
  if (/Expand-Archive|ExtractToFile|unzip\b|\b7z\b|\btar\s+-/i.test(combined)) {
    return { action: "解压归档文件", hint: fileHint };
  }
  if (/\bSAVED=|\.save\(|\bto_excel\b|\bOut-File\b|\bSet-Content\b|\b(?:Document|Workbook|Presentation)\(/.test(cmd)) {
    return { action: "生成交付文件", hint: fileHint };
  }
  if (/openpyxl|pandas|Excel\.Application|\.xlsx\b|\.xls\b|\.csv\b/i.test(combined)) {
    return { action: "读取表格数据", hint: fileHint };
  }
  if (/pypdf|pdfplumber|pymupdf|\bfitz\b|\.pdf\b/i.test(combined)) {
    return { action: "解析 PDF 文档", hint: fileHint };
  }
  if (/python-docx|import\s+docx|Word\.Application|\.docx\b|\.doc\b/i.test(combined)) {
    return { action: "读取 Word 文档", hint: fileHint };
  }
  if (/python-pptx|\.pptx\b|\.ppt\b/i.test(combined)) {
    return { action: "读取演示文稿", hint: fileHint };
  }
  if (/Get-ChildItem|\bdir\b|\bls\b|\bfind\b|os\.walk|os\.listdir/i.test(cmd)) {
    return { action: "查看目录文件" };
  }
  if (/Get-Content|Select-String|\bcat\b|\brg\b|\bgrep\b|\bhead\b|\btail\b/i.test(cmd)) {
    return { action: "检索文件内容", hint: fileHint };
  }
  if (/Invoke-WebRequest|Invoke-RestMethod|\bcurl\b|requests\.get|urllib/i.test(cmd)) {
    return { action: "获取网络数据" };
  }
  if (/\b(npm|pnpm|yarn|vitest|pytest|cargo|tsc)\b/i.test(cmd)) {
    const shortCmd = truncatePreview(cmd.replace(/\s+/g, " "), 48);
    return { action: "运行构建与校验", hint: shortCmd };
  }
  if (/\bgit\s+/i.test(cmd)) {
    return { action: "检查代码仓库" };
  }
  if (/Copy-Item|Move-Item|Remove-Item|New-Item|\bmkdir\b|\bmv\b|\bcp\b/i.test(cmd)) {
    return { action: "整理工作区文件", hint: fileHint };
  }
  if (/\bpython(?:3)?\b/i.test(cmd)) {
    return { action: "运行脚本分析", hint: fileHint };
  }
  return {
    action: "执行命令",
    hint: fileHint ?? (!isNoisyOutputSummary(summary) ? summary : undefined),
  };
}

export interface HumanStepPresentation {
  /** 简洁中文动词短语（不含“正在”），如「读取表格数据」「查看目录文件」。 */
  action: string;
  /** 实时展示文案：执行中自动带「正在……」，其余状态为简洁中文动作。 */
  headline: string;
  /** 可选短提示（如文件名、搜索关键词、简短结果），已过滤报错堆栈与 PowerShell 噪音。 */
  detail: string;
}

/** 把工具步骤投影为简洁易懂的中文意图与短提示，避免满屏「执行命令 + 堆栈噪音」。 */
export function formatHumanStep(step: ExecutionStep): HumanStepPresentation {
  const rawCommand = extractRawCommand(step.input);
  const rawSummary = step.summary ?? "";
  const rawResult = step.result ?? "";

  let action = toolDisplayName(step.name);
  let detail = "";

  if (step.name === "shell" || step.name === "powershell") {
    const inferred = inferShellAction(rawCommand, rawSummary, rawResult);
    action = inferred.action;
    if (inferred.hint && !isNoisyOutputSummary(inferred.hint)) {
      detail = inferred.hint;
    } else if (step.state === "running" && rawSummary && !isNoisyOutputSummary(rawSummary)) {
      detail = truncatePreview(rawSummary, 52);
    }
  } else if (step.name === "file_read" || step.name === "file_write") {
    const fileHint = extractFileHint(rawCommand);
    detail =
      !isNoisyOutputSummary(rawSummary)
        ? rawSummary
        : fileHint ?? (rawCommand ? truncatePreview(rawCommand, 52) : "");
  } else if (step.name === "web_search" || step.name === "harmony_web_search") {
    action = "联网检索信息";
    detail = !isNoisyOutputSummary(rawSummary) ? rawSummary : truncatePreview(rawCommand, 52);
  } else if (step.name === "web_fetch") {
    action = "读取网页内容";
    detail = !isNoisyOutputSummary(rawSummary) ? rawSummary : truncatePreview(rawCommand, 52);
  } else if (step.name === "memory_search") {
    action = "检索长期记忆";
    detail = !isNoisyOutputSummary(rawSummary) ? rawSummary : "";
  } else if (step.name === "memory_append" || step.name === "memory_update" || step.name === "memory_delete") {
    action = "更新长期记忆";
    detail = "";
  } else if (step.name === "ask_user") {
    action = "等待你的确认";
    detail = "";
  } else if (step.name.startsWith("harvis_")) {
    detail = summarizeHarvisDetail(step.name, step.input, rawSummary);
  } else {
    detail = !isNoisyOutputSummary(rawSummary) ? rawSummary : "";
  }

  let headline: string;
  switch (step.state) {
    case "running":
      headline =
        HARVIS_RUNNING_HEADLINES[step.name] ??
        (action.startsWith("正在") ? action : `正在${action}`);
      break;
    case "awaiting_approval":
      headline = `等待确认：${action}`;
      break;
    case "failed":
      headline = action;
      if (!detail) detail = "执行未成功，点击查看详情";
      break;
    case "cancelled":
      headline = `${action}（已取消）`;
      break;
    case "pending":
      headline = `待处理：${action}`;
      break;
    case "completed":
    default:
      headline = action;
      break;
  }

  return { action, headline, detail };
}

const STAGE_BUCKET_MAP: Record<string, string> = {
  查看目录文件: "探索与梳理工作区文件",
  检索文件内容: "探索与梳理工作区文件",
  整理工作区文件: "探索与梳理工作区文件",
  检查运行环境: "检查与准备运行环境",
  安装依赖组件: "检查与准备运行环境",
  解压归档文件: "解压并提取素材文件",
  读取表格数据: "解析与汇总文档数据",
  "解析 PDF 文档": "解析与汇总文档数据",
  "读取 Word 文档": "解析与汇总文档数据",
  读取演示文稿: "解析与汇总文档数据",
  读取文件: "解析与汇总文档数据",
  联网检索信息: "联网检索与查证资料",
  获取网络数据: "联网检索与查证资料",
  读取网页内容: "联网检索与查证资料",
  操作浏览器: "浏览页面核验细节",
  打开网页: "浏览页面核验细节",
  截取页面视图: "浏览页面核验细节",
  点击页面元素: "浏览页面核验细节",
  调整页面视口: "浏览页面核验细节",
  执行页面交互: "浏览页面核验细节",
  查看图片内容: "查看并核对视觉素材",
  检索长期记忆: "同步与检索长期记忆",
  更新长期记忆: "同步与检索长期记忆",
  运行脚本分析: "运行脚本与分析数据",
  运行构建与校验: "运行构建与结果校验",
  生成交付文件: "生成并保存交付成果",
  生成文档: "生成并保存交付成果",
  生成表格: "生成并保存交付成果",
  生成演示文稿: "生成并保存交付成果",
  生成办公文档: "生成并保存交付成果",
  写入文件: "编辑与保存文件",
  编辑文件: "编辑与保存文件",
  "Harvis 创作图片": "Harvis 创作图片",
  "Harvis 创作音乐": "Harvis 创作音乐",
  "Harvis 创作视频": "Harvis 创作视频",
  "查询 Harvis 创作进度": "跟进 Harvis 创作进度",
  "保存 Harvis 创作成品": "保存 Harvis 创作成品",
};

/**
 * 当模型未主动调用 update_task_plan 且工具执行步数达到 3 步及以上时，
 * 按工具意图自动归并为简洁中文阶段清单，保证复杂任务同样呈现清晰的阶段规划卡片。
 */
export function deriveFallbackPlan(
  steps: ExecutionStep[],
  turnTerminal: boolean,
): ExecutionPlanItem[] {
  if (steps.length < 3) return [];

  const buckets: Array<{ label: string; active: boolean; count: number }> = [];
  for (const step of steps) {
    const human = formatHumanStep(step);
    const label = STAGE_BUCKET_MAP[human.action] ?? human.action;
    const isActive = step.state === "running" || step.state === "awaiting_approval";
    const existing = buckets.find((b) => b.label === label);
    if (existing) {
      existing.count += 1;
      if (isActive) existing.active = true;
    } else {
      buckets.push({ label, active: isActive, count: 1 });
    }
  }

  const anyActive = buckets.some((b) => b.active);
  return buckets.map((bucket, idx) => {
    const isLast = idx === buckets.length - 1;
    const status: ExecutionPlanItem["status"] =
      bucket.active || (!turnTerminal && !anyActive && isLast)
        ? "in_progress"
        : "completed";
    return {
      id: `auto-stage-${idx + 1}`,
      content: bucket.label,
      status,
    };
  });
}
