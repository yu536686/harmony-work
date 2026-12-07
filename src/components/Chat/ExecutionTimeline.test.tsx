import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import "../../i18n";
import type { TurnExecutionModel } from "./execution/types";
import ExecutionTimeline from "./ExecutionTimeline";

const model = (overrides: Partial<TurnExecutionModel> = {}): TurnExecutionModel => ({
  sessionId: "session-1",
  state: "running",
  iteration: 1,
  reasoning: [],
  plan: [
    { id: "plan-1", content: "读取并整理素材", status: "completed" },
    { id: "plan-2", content: "生成并验证", status: "in_progress" },
  ],
  steps: [
    {
      id: "tool-1",
      kind: "tool",
      name: "file_read",
      state: "completed",
      summary: "已读取 12 个文件",
      input: { path: "E:/workspace/materials" },
      result: "读取完成",
      expanded: false,
    },
    {
      id: "tool-2",
      kind: "tool",
      name: "shell",
      state: "running",
      summary: "npm test -- --run",
      input: { command: "npm test -- --run" },
      expanded: true,
    },
  ],
  finalText: "",
  artifacts: [],
  ...overrides,
});

describe("ExecutionTimeline", () => {
  it("执行中仅展示当前单步滚轮，手动展开后才显示全部步骤并支持切换详情", async () => {
    const onToggleStep = vi.fn();
    const current = model();
    const { rerender } = render(
      <ExecutionTimeline model={current} onToggleStep={onToggleStep} />,
    );

    // Default collapsed ticker shows active step only, not stacked previous steps
    expect(screen.getByText("npm test -- --run")).toBeVisible();
    expect(screen.queryByRole("button", { name: /读取文件/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "展开全部执行步骤" }));
    expect(screen.getAllByLabelText("已完成").length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText("执行中").length).toBeGreaterThan(0);
    expect(screen.queryByText("E:/workspace/materials")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /读取文件/ }));
    expect(onToggleStep).toHaveBeenCalledWith("tool-1");

    rerender(
      <ExecutionTimeline
        model={{
          ...current,
          steps: current.steps.map((step) =>
            step.id === "tool-1" ? { ...step, expanded: true } : step,
          ),
        }}
        onToggleStep={onToggleStep}
      />,
    );
    expect(screen.getByText("E:/workspace/materials")).toBeVisible();
  });

  it("allows a keyboard user to expand steps and toggle a completed step", async () => {
    const onToggleStep = vi.fn();
    render(<ExecutionTimeline model={model()} onToggleStep={onToggleStep} />);

    await userEvent.click(screen.getByRole("button", { name: "展开全部执行步骤" }));
    const step = screen.getByRole("button", { name: /读取文件/ });
    step.focus();
    await userEvent.keyboard("{Enter}");

    expect(onToggleStep).toHaveBeenCalledWith("tool-1");
  });

  it("只显示公开思考摘要，不读取未知 raw reasoning 字段", async () => {
    const completed = model({
      state: "completed",
      reasoning: [
        {
          id: "reasoning-1",
          summaryIndex: 0,
          text: "已完成素材核对并确定页面结构。",
          streaming: false,
        },
      ],
    }) as TurnExecutionModel & { rawReasoning?: string };
    completed.rawReasoning = "不应显示的隐藏推理";

    render(<ExecutionTimeline model={completed} onToggleStep={vi.fn()} />);

    expect(screen.queryByText("已完成素材核对并确定页面结构。")).not.toBeInTheDocument();
    expect(screen.queryByText("不应显示的隐藏推理")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /已完成.*步骤/ }));
    await userEvent.click(screen.getByRole("button", { name: /思考过程/ }));
    expect(screen.getByText("已完成素材核对并确定页面结构。")).toBeVisible();
    expect(screen.queryByText("不应显示的隐藏推理")).not.toBeInTheDocument();
  });

  it("成功与失败均默认收起细粒度步骤详情，按需展开查看", async () => {
    const options = { onToggleStep: vi.fn() };
    const steps = model().steps.map((step) => ({ ...step, state: "completed" as const, expanded: false }));
    const { rerender } = render(<ExecutionTimeline {...options} model={model({ state: "completed", steps, plan: [] })} />);
    expect(screen.queryByRole("button", { name: /读取文件/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /已完成 2 个步骤/ }));
    expect(screen.getByRole("button", { name: /读取文件/ })).toBeVisible();

    rerender(<ExecutionTimeline {...options} model={model({
      state: "failed",
      steps: [{ ...steps[0], state: "failed", expanded: false, isError: true, result: "文件不存在" }],
      plan: [],
    })} />);
    // 默认收起，不自动刷屏展示失败详情
    expect(screen.queryByText("文件不存在")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "展开全部执行步骤" }));
    expect(screen.getByRole("button", { name: /读取文件/ })).toBeVisible();
    expect(screen.queryByText("文件不存在")).not.toBeInTheDocument();
  });

  it("多步骤任务在执行中直接展示中文任务规划卡片，细化步骤按需展开", () => {
    render(<ExecutionTimeline model={model()} onToggleStep={vi.fn()} />);
    expect(screen.getByText("读取并整理素材")).toBeVisible();
    expect(screen.getByText("生成并验证")).toBeVisible();
    expect(screen.getByText("正在运行构建与校验")).toBeVisible();
  });

  it("流式思考在无工具步骤时于滚动条显示正在思考，展开后展示思考全文", async () => {
    render(
      <ExecutionTimeline
        model={model({
          steps: [],
          plan: [],
          reasoning: [
            {
              id: "reasoning-1",
              summaryIndex: 0,
              text: "正在对比参考素材",
              streaming: true,
            },
          ],
        })}
        onToggleStep={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("正在思考")).toBeVisible();
    expect(screen.getByText("正在对比参考素材")).toBeVisible();
  });

  it("空闲且没有内容时不渲染占位面板", () => {
    const { container } = render(
      <ExecutionTimeline
        model={model({ state: "idle", plan: [], steps: [], reasoning: [] })}
        onToggleStep={vi.fn()}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("模型未调用规划工具但步骤达到 3 步以上时，自动归纳中文阶段卡片", () => {
    render(
      <ExecutionTimeline
        model={model({
          plan: [],
          steps: [
            { id: "s1", kind: "tool", name: "harmony_web_search", state: "completed", summary: "OMEGA 星座", input: { query: "OMEGA 星座" }, expanded: false },
            { id: "s2", kind: "tool", name: "browser_navigate", state: "completed", summary: "https://example.com", input: { url: "https://example.com" }, expanded: false },
            { id: "s3", kind: "tool", name: "shell", state: "running", summary: "", input: { command: "python -c \"wb.save('out.xlsx')\"" }, expanded: false },
          ],
        })}
        onToggleStep={vi.fn()}
      />,
    );
    expect(screen.getByText("联网检索与查证资料")).toBeVisible();
    expect(screen.getByText("浏览页面核验细节")).toBeVisible();
    expect(screen.getByText("生成并保存交付成果")).toBeVisible();
  });

    it("简单对话已完成且无工具步骤或计划时不残留执行中转圈条", () => {
    const { container } = render(
      <ExecutionTimeline
        model={model({ state: "completed", plan: [], steps: [], reasoning: [] })}
        onToggleStep={vi.fn()}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("将 Harvis 工具步骤中文化并隐藏原始 MCP JSON 包装", async () => {
    render(
      <ExecutionTimeline
        model={model({
          state: "running",
          plan: [],
          steps: [
            {
              id: "h1",
              kind: "tool",
              name: "harvis_image_generate",
              state: "running",
              summary: '{"appContext":null,"arguments":{"canvas_preset":"store-poster","prompt":"极简主义腕表海报","reference_paths":["C:/watch.png"]}}',
              input: {
                appContext: null,
                arguments: {
                  canvas_preset: "store-poster",
                  prompt: "极简主义腕表海报",
                  reference_paths: ["C:/watch.png"],
                },
              },
              expanded: false,
            },
            {
              id: "h2",
              kind: "tool",
              name: "harvis_music_generate",
              state: "completed",
              summary: "",
              input: { arguments: { title: "品牌 BGM", prompt: "luxury piano" } },
              expanded: false,
            },
          ],
        })}
        onToggleStep={vi.fn()}
      />,
    );

    expect(screen.getByText("Harvis 正在创作图片")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "展开全部执行步骤" }));
    expect(screen.getByText("Harvis 创作音乐")).toBeVisible();
    expect(screen.getAllByText(/图生图 · 门店海报 · 极简主义腕表海报/).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/appContext/)).not.toBeInTheDocument();
  });
});
