import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MarketingUser } from "../../services/tauri/marketing";
import HarvisModelSettings from "./HarvisModelSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function setAccount(id: string | null, approvalStatus: MarketingUser["approvalStatus"] = "active") {
  const key = "workbuddy.marketingUser";
  if (id) localStorage.setItem(key, JSON.stringify({ id, approvalStatus }));
  else localStorage.removeItem(key);
  window.dispatchEvent(new StorageEvent("storage", { key }));
}

function accountOptions(userId: string) {
  return {
    userId,
    models: [
      { id: `${userId}-image`, label: "Harmony Image", kind: "image" },
      { id: `${userId}-video`, kind: "video" },
      { id: `${userId}-music`, label: "Harmony Music", kind: "music" },
      { id: "chat-only", kind: "chat" },
    ],
    selections: { image: `${userId}-image`, video: "", music: "" },
  };
}

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  setAccount("A");
});

afterEach(() => {
  cleanup();
  setAccount(null);
});

it("does not fetch or show model choices for signed-out or inactive accounts", async () => {
  setAccount(null);
  vi.mocked(invoke).mockResolvedValue(accountOptions("A"));
  render(<HarvisModelSettings visible />);
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  act(() => setAccount("A", "pending"));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  act(() => setAccount("A", "disabled"));
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(invoke).not.toHaveBeenCalled();
  act(() => setAccount("A"));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "生图" })).toBeEnabled());
});

it("shows only the matching model kinds and saves or clears a choice immediately", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(accountOptions("A")).mockResolvedValue(undefined);
  render(<HarvisModelSettings visible />);
  const image = screen.getByRole("combobox", { name: "生图" });
  expect(image).toBeDisabled();
  await waitFor(() => expect(image).toBeEnabled());
  expect(invoke).toHaveBeenCalledWith("harvis_account_options");
  expect(image).toHaveValue("A-image");
  expect(within(image).getByRole("option", { name: "Harmony Image" })).toBeInTheDocument();
  expect(within(image).queryByRole("option", { name: "Harmony Music" })).not.toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "chat-only" })).not.toBeInTheDocument();
  const video = screen.getByRole("combobox", { name: "视频" });
  expect(within(video).getByRole("option", { name: "A-video" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "音乐" })).toBeEnabled();

  fireEvent.change(video, { target: { value: "A-video" } });
  await waitFor(() => expect(video).toHaveValue("A-video"));
  expect(invoke).toHaveBeenCalledWith("harvis_set_model", { kind: "video", model: "A-video" });
  fireEvent.change(image, { target: { value: "" } });
  await waitFor(() => expect(image).toHaveValue(""));
  expect(invoke).toHaveBeenCalledWith("harvis_set_model", { kind: "image", model: "" });
});

it("keeps the previous selection on a failed catalog refresh and retries", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(accountOptions("A"))
    .mockRejectedValueOnce("网络连接失败，请检查网络后重试。")
    .mockResolvedValueOnce(accountOptions("A"));
  const view = render(<HarvisModelSettings visible />);
  const image = screen.getByRole("combobox", { name: "生图" });
  await waitFor(() => expect(image).toHaveValue("A-image"));
  view.rerender(<HarvisModelSettings visible={false} />);
  view.rerender(<HarvisModelSettings visible />);
  expect(await screen.findByRole("alert")).toHaveTextContent("网络连接失败，请检查网络后重试。");
  expect(image).toBeDisabled();
  expect(image).toHaveValue("A-image");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(image).toBeEnabled());
  expect(image).toHaveValue("A-image");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("keeps the effective selection until a failed save is retried successfully", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(accountOptions("A"))
    .mockRejectedValueOnce("暂时无法保存，请重试。")
    .mockResolvedValueOnce(undefined);
  render(<HarvisModelSettings visible />);
  const image = screen.getByRole("combobox", { name: "生图" });
  await waitFor(() => expect(image).toHaveValue("A-image"));
  fireEvent.change(image, { target: { value: "" } });
  expect(image).toBeDisabled();
  expect(image).toHaveValue("A-image");
  expect(await screen.findByRole("alert")).toHaveTextContent("暂时无法保存，请重试。");
  expect(image).toHaveValue("A-image");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(image).toHaveValue(""));
  expect(invoke).toHaveBeenLastCalledWith("harvis_set_model", { kind: "image", model: "" });
});

it("rejects a catalog returned for a different account", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(accountOptions("B"));
  render(<HarvisModelSettings visible />);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByRole("combobox", { name: "生图" })).toBeDisabled();
  expect(screen.queryByRole("option", { name: "Harmony Image" })).not.toBeInTheDocument();
});

it("ignores a delayed catalog after switching away and back to the same account", async () => {
  let resolveOld!: (value: ReturnType<typeof accountOptions>) => void;
  vi.mocked(invoke)
    .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce(accountOptions("B"))
    .mockResolvedValueOnce({ ...accountOptions("A"), selections: { image: "", video: "", music: "" } });
  render(<HarvisModelSettings visible />);
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  act(() => setAccount("B"));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "生图" })).toHaveValue("B-image"));
  act(() => setAccount("A"));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "生图" })).toBeEnabled());
  await act(async () => resolveOld(accountOptions("A")));
  expect(screen.getByRole("combobox", { name: "生图" })).toHaveValue("");
});

it("does not carry a pending save or its failure into another account", async () => {
  let rejectSave!: (reason: string) => void;
  vi.mocked(invoke)
    .mockResolvedValueOnce(accountOptions("A"))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }))
    .mockResolvedValueOnce(accountOptions("B"));
  render(<HarvisModelSettings visible />);
  const image = screen.getByRole("combobox", { name: "生图" });
  await waitFor(() => expect(image).toHaveValue("A-image"));
  fireEvent.change(image, { target: { value: "" } });
  act(() => setAccount("B"));
  await waitFor(() => expect(screen.getByRole("combobox", { name: "生图" })).toHaveValue("B-image"));
  await act(async () => rejectSave("A save failed"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "生图" })).toBeEnabled();
});
