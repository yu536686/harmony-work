import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import AtelierLaunchpad, { ATELIER_STARTERS, mergeStarterPrompt } from "./AtelierLaunchpad";

describe("AtelierLaunchpad", () => {
  it("renders all four quick workflow starters and forwards the selected prompt", () => {
    const onSelectPrompt = vi.fn();
    render(<AtelierLaunchpad onSelectPrompt={onSelectPrompt} />);

    expect(screen.getByRole("region", { name: "快捷工作流启动台" })).toBeInTheDocument();
    for (const starter of ATELIER_STARTERS) {
      expect(screen.getByRole("button", { name: new RegExp(starter.title) })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: /官方资料检索与报告交付/ }));
    expect(onSelectPrompt).toHaveBeenCalledWith(ATELIER_STARTERS[0].prompt);
  });

  it("fills empty drafts and appends cleanly without overwriting edited drafts", () => {
    expect(mergeStarterPrompt("", "模板内容")).toBe("模板内容");
    expect(mergeStarterPrompt("   ", "模板内容")).toBe("模板内容");
    expect(mergeStarterPrompt("已有草稿", "模板内容")).toBe("已有草稿\n模板内容");
  });
});
