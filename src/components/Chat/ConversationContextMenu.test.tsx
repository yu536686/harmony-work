import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import ConversationContextMenu from "./ConversationContextMenu";

describe("ConversationContextMenu", () => {
  it("opens a submenu by keyboard and runs only the selected action", async () => {
    const open = vi.fn();
    const close = vi.fn();
    render(<ConversationContextMenu x={100} y={80} onClose={close}
      actions={[{ label: "打开方式", items: [{ label: "系统应用", run: open }] }]} />);
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("menu", { name: "打开方式" })).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    await userEvent.keyboard("{End}{Enter}");
    expect(open).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
  it("focuses the first action and runs only the explicitly selected action", async () => {
    const copy = vi.fn();
    const add = vi.fn();
    const close = vi.fn();
    render(<ConversationContextMenu x={100} y={80} onClose={close} actions={[
      { label: "复制", run: copy },
      { label: "添加到对话", run: add },
    ]} />);
    expect(screen.getByRole("menuitem", { name: "复制" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(copy).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("dismisses with Escape without taking an action", async () => {
    const run = vi.fn();
    const close = vi.fn();
    render(<ConversationContextMenu x={100} y={80} onClose={close} actions={[
      { label: "打开链接", run },
    ]} />);
    await userEvent.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });
});
