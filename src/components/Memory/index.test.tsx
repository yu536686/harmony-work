import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { store } from "../../store";
import "../../i18n";
import Memory from "./index";

describe("manual memory consolidation", () => {
  it.each([
    [{ status: "no_change", memory_changes: { added: 0, updated: 0, removed: 0 } }, /未新增或更新记忆/],
    [{ status: "success", memory_changes: { added: 1, updated: 0, removed: 0 } }, /新增 1 条/],
    [{ status: "failed", error: "provider timeout" }, /provider timeout/],
  ] as const)("reports the returned outcome without a task event: %o", async (outcome, label) => {
    let finished = false;
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "list_tasks") return { tasks: [], total: 0 };
      if (command === "list_memories") {
        const saved = finished && outcome.status === "success" ? [{
          id: "fixture-memory",
          content: "验收报告使用简洁中文。",
          category: "general",
          kind: "preference",
          visibility: "private",
          confidence: 0.9,
        }] : [];
        return { memories: saved, total: saved.length };
      }
      if (command === "run_memory_consolidation_now") {
        finished = true;
        return outcome;
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    render(<Provider store={store}><Memory /></Provider>);
    await userEvent.click(screen.getByRole("button", { name: "立即整理" }));
    expect(await screen.findByText(label)).toBeVisible();
    await waitFor(() => expect(screen.getByRole("button", { name: "立即整理" })).toBeEnabled());
    if (outcome.status === "success") expect(screen.getByText("验收报告使用简洁中文。")).toBeVisible();
  });
});
