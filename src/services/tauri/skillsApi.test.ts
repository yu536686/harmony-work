// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { harmonyMarketApi, skillsApi } from "./config";

const mockInvoke = vi.mocked(invoke);
beforeEach(() => { mockInvoke.mockReset(); });

it("uninstalls a confirmed registration by ID even when its name differs", async () => {
  await skillsApi.uninstall("Friendly label", "legacy-folder");
  expect(mockInvoke).toHaveBeenCalledWith("uninstall_skill", {
    skillName: "Friendly label", skillId: "legacy-folder",
  });
});

it("initializes only the selected registration using the existing sync command", async () => {
  await skillsApi.initialize("legacy-folder");
  expect(mockInvoke).toHaveBeenCalledWith("sync_skills_from_disk", { initializeSkillId: "legacy-folder" });
});

it("checks one exact Harmony ID, separately from downloading anything", async () => {
  await harmonyMarketApi.lookup("package-slug");
  expect(mockInvoke).toHaveBeenCalledExactlyOnceWith("harmony_market_search", {
    query: "", limit: 2, exactSlug: "package-slug",
  });
});

it("passes the selected registration and checked version when applying an update", async () => {
  await harmonyMarketApi.install("package-slug", { skillId: "local-name", expectedVersion: "2.0+build" });
  expect(mockInvoke).toHaveBeenCalledExactlyOnceWith("harmony_market_install", {
    slug: "package-slug", skillId: "local-name", expectedVersion: "2.0+build",
  });
});
