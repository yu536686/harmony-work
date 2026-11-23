import { describe, expect, it } from "vitest";
import { mainChatCapability } from "./providerCapabilities";

describe("main chat provider contract", () => {
  it("does not advertise Messages or Chat Completions endpoints as Responses", () => {
    for (const provider of ["anthropic", "qwen", "minimax", "zhipu", "kimi", "siliconflow", "deepseek"]) {
      expect(mainChatCapability(provider, false).selectable).toBe(false);
      expect(mainChatCapability(provider, false).message).toMatch(/Responses/);
    }
  });
  it("exposes official DeepSeek on Windows only", () => {
    expect(mainChatCapability("deepseek", true)).toMatchObject({ selectable: true, wireApi: "responses" });
    expect(mainChatCapability("deepseek", true).message).toContain("Alpha Search");
    expect(mainChatCapability("deepseek", false).selectable).toBe(false);
  });
  it("allows configured Responses gateways without claiming every custom endpoint works", () => {
    for (const provider of ["harmony", "openai", "custom"]) {
      expect(mainChatCapability(provider).selectable).toBe(true);
      expect(mainChatCapability(provider).wireApi).toBe("responses");
    }
    expect(mainChatCapability("custom").message).toContain("仅 Chat Completions");
    expect(mainChatCapability("unknown").selectable).toBe(false);
  });
});
