export interface MainChatCapability { selectable: boolean; wireApi: "responses"; message: string }

/** Main conversations use Codex Responses; vision/embedding adapters have their own contracts. */
export function mainChatCapability(provider: string, isWindows = /Windows/i.test(globalThis.navigator?.userAgent ?? "")): MainChatCapability {
  if (provider === "deepseek" && isWindows) {
    return { selectable: true, wireApi: "responses", message: "DeepSeek 官方 Responses 接口。使用官方 Key 和 deepseek-flash 可试用 Alpha Search，搜索由 DeepSeek 计费。" };
  }
  if (provider === "harmony" || provider === "openai") {
    return { selectable: true, wireApi: "responses", message: "主会话使用 Responses API，请选择该接口支持的模型。" };
  }
  if (provider === "custom") {
    return { selectable: true, wireApi: "responses", message: "自定义接口必须支持 /v1/responses；仅 Chat Completions 兼容的接口无法用于主会话。" };
  }
  return { selectable: false, wireApi: "responses", message: "此提供商的默认接口尚未接入主会话所需的 Responses 协议。可通过支持 Responses 的网关配置为自定义接口；原配置与密钥会保留。" };
}
