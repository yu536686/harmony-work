import { describe, expect, it } from "vitest";
import { composerShortcut } from "./composerKeyboard";

describe("composerShortcut", () => {
  const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };

  it("does not send while the Windows IME is confirming a candidate", () => {
    expect(composerShortcut({ ...enter, isComposing: true }, false)).toBe("ime");
    expect(composerShortcut({ ...enter, keyCode: 229 }, false)).toBe("ime");
    expect(composerShortcut(enter, true)).toBe("ime");
  });

  it("leaves candidate navigation to the input method instead of chat history", () => {
    expect(composerShortcut({ ...enter, key: "ArrowUp" }, true)).toBe("ime");
  });

  it("sends on a separate Enter after composition and still allows a newline", () => {
    expect(composerShortcut(enter, false)).toBe("send");
    expect(composerShortcut({ ...enter, shiftKey: true }, false)).toBe("other");
  });
});
