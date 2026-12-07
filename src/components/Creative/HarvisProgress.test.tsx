import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HarvisProgress from "./HarvisProgress";

describe("Harvis progress", () => {
  it("shows an indeterminate bar until a real value arrives, then displays that value", () => {
    const { rerender } = render(<HarvisProgress phase="queued" progress={null} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("排队中")).toBeVisible();
    rerender(<HarvisProgress phase="generating" progress={42} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("42%")).toBeVisible();
  });

  it("keeps file saving indeterminate, then shows completion", () => {
    const { rerender } = render(<HarvisProgress phase="saving" progress={100} />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.getByText("正在保存")).toBeVisible();
    rerender(<HarvisProgress phase="completed" progress={100} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });
});
