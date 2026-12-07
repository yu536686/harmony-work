import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import HarvisChatJobs, { sanitizeHarvisError } from "./HarvisChatJobs";

vi.mock("../Creative/useWindowsHarvisJobs", () => ({
  useWindowsHarvisJobs: vi.fn(),
}));

import { useWindowsHarvisJobs } from "../Creative/useWindowsHarvisJobs";

describe("HarvisChatJobs", () => {
  it("renders an animated Harvis 创作 progress card while generating", () => {
    vi.mocked(useWindowsHarvisJobs).mockReturnValue({
      jobs: [
        {
          taskId: "task-1",
          ownerId: "user-1",
          sessionId: "sess-1",
          kind: "image",
          model: "gpt-image-2",
          prompt: "极简主义欧米茄腕表产品海报，大量留白",
          status: "processing",
          phase: "generating",
          progress: 64,
          canSaveToWorkspace: true,
          createdAt: 1,
        },
      ],
      error: undefined,
      refresh: vi.fn(),
    });

    const { container } = render(
      <HarvisChatJobs sessionId="sess-1" onOpen={vi.fn()} onOpenUrl={vi.fn()} />
    );

    expect(screen.getByText("Harvis 创作 · 图片")).toBeVisible();
    expect(screen.getByText("创作中")).toBeVisible();
    expect(screen.getByText("极简主义欧米茄腕表产品海报，大量留白")).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "64");
    expect(container.querySelector(".harvis-chat-job.is-active")).not.toBeNull();
  });

  it("renders structured Harvis error card and strips raw HTML from 413 responses", () => {
    vi.mocked(useWindowsHarvisJobs).mockReturnValue({
      jobs: [],
      error: "Reference image upload returned HTTP 413 Payload Too Large: <html><body><h1>413 Request Entity Too Large</h1></body></html>",
      refresh: vi.fn(),
    });

    render(<HarvisChatJobs sessionId="sess-1" onOpen={vi.fn()} onOpenUrl={vi.fn()} />);

    expect(screen.getByText("Harvis 创作")).toBeVisible();
    expect(screen.getByText("提交失败")).toBeVisible();
    expect(screen.getByText("参考图文件过大，超出服务端上传限制，请压缩图片后重试。")).toBeVisible();
    expect(sanitizeHarvisError("<html><body>502 Bad Gateway</body></html>")).toContain("HTTP 502");
  });
});
