import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import ReactMarkdown from "react-markdown";
import { messageImageSrc, safeMessageUrl } from "./messageImage";
import { isLocalPath, localFileKey } from "./linkify";

const convertFileSrc = vi.fn((path: string) => `asset:${path}`);
vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => convertFileSrc(path) }));

describe("conversation images", () => {
  beforeEach(() => convertFileSrc.mockClear());

  it("converts Windows and file URI paths through the asset protocol", () => {
    expect(messageImageSrc("E:\\skills\\theme-style-grid.png")).toBe("asset:E:\\skills\\theme-style-grid.png");
    expect(messageImageSrc("file:///C:/Program%20Files/theme.png")).toBe("asset:C:\\Program Files\\theme.png");
    expect(convertFileSrc).toHaveBeenCalledTimes(2);
  });

  it("keeps safe remote and embedded images but rejects executable URLs", () => {
    expect(messageImageSrc("https://example.com/theme.png")).toBe("https://example.com/theme.png");
    expect(messageImageSrc("data:image/png;base64,aGVsbG8=")).toBe("data:image/png;base64,aGVsbG8=");
    expect(messageImageSrc("javascript:alert(1)")).toBe("");
    expect(safeMessageUrl("file:///E:/skills/theme.png")).toBe("file:///E:/skills/theme.png");
    expect(safeMessageUrl("data:image/png;base64,aGVsbG8=")).toBe("data:image/png;base64,aGVsbG8=");
    expect(safeMessageUrl("javascript:alert(1)")).toBe("");
  });

  it("keeps the encoded Windows destination emitted by the Markdown parser clickable", () => {
    const native = "C:\\Users\\test\\Desktop\\腕表 #1.png";
    render(createElement(ReactMarkdown, { urlTransform: safeMessageUrl }, `[腕表图片](<${native}>)`));
    const link = screen.getByRole("link", { name: "腕表图片" });
    const normalized = "file:///C:/Users/test/Desktop/%E8%85%95%E8%A1%A8%20%231.png";
    expect(link).toHaveAttribute("href", normalized);
    expect(localFileKey(normalized)).toBe(localFileKey(native));
    expect(localFileKey("/Users/test/Report.pdf")).not.toBe(localFileKey("/Users/test/report.pdf"));
  });

  it("normalizes leading-slash Windows paths (/C:/...) so clicking never navigates the main WebView", () => {
    const leadingSlash = "/C:/Users/yu536/harmony/screenshots/desktop_20261126_2.png";
    const native = "C:\\Users\\yu536\\harmony\\screenshots\\desktop_20261126_2.png";
    render(createElement(ReactMarkdown, { urlTransform: safeMessageUrl }, `[桌面截图](<${leadingSlash}>)`));
    const link = screen.getByRole("link", { name: "桌面截图" });
    const expectedUri = "file:///C:/Users/yu536/harmony/screenshots/desktop_20261126_2.png";
    expect(link).toHaveAttribute("href", expectedUri);
    expect(isLocalPath(leadingSlash)).toBe(true);
    expect(isLocalPath(expectedUri)).toBe(true);
    expect(localFileKey(leadingSlash)).toBe(localFileKey(native));
    expect(messageImageSrc(leadingSlash)).toBe(`asset:${native}`);
  });
});
