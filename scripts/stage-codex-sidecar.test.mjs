import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { codexSidecarPaths, codexTarget, pinnedCodexVersion } from "./stage-codex-sidecar.mjs";

test("maps supported platforms to Codex native package layouts", () => {
  assert.deepEqual(codexTarget("darwin", "arm64"), [
    "darwin-arm64",
    "aarch64-apple-darwin",
    "codex",
  ]);
  assert.deepEqual(codexTarget("win32", "x64"), [
    "win32-x64",
    "x86_64-pc-windows-msvc",
    "codex.exe",
  ]);
});

test("stages the sidecar under the Tauri resource tree", () => {
  const paths = codexSidecarPaths("linux", "x64");
  const source = paths.source.replaceAll("\\", "/");
  const destination = paths.destination.replaceAll("\\", "/");
  assert.match(source, /@openai\/codex-linux-x64\/vendor\/x86_64-unknown-linux-musl/);
  assert.match(destination, /src-tauri\/resources\/codex\/codex$/);
});

test("rejects an unsupported target", () => {
  assert.throws(() => codexTarget("freebsd", "x64"), /Unsupported Codex sidecar target/);
});

test("resolves the Windows binary inside the complete vendor layout", () => {
  const { source, destination } = codexSidecarPaths("win32", "x64");
  assert.match(source.replaceAll("\\", "/"), /x86_64-pc-windows-msvc\/bin\/codex\.exe$/);
  assert.match(destination.replaceAll("\\", "/"), /resources\/codex\/bin\/codex\.exe$/);
});

test("keeps the Darwin binary inside the complete vendor layout", () => {
  const { source, destination } = codexSidecarPaths("darwin", "arm64");
  assert.match(source.replaceAll("\\", "/"), /harmony-codex-darwin-arm64\/vendor\/aarch64-apple-darwin\/bin\/codex$/);
  assert.match(destination.replaceAll("\\", "/"), /resources\/codex\/bin\/codex$/);
});

test("keeps both Mac architectures on the same runtime pin without changing Windows", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const config = readFileSync(new URL("../src-tauri/src/codex_runtime/config.rs", import.meta.url), "utf8");
  const macVersion = pinnedCodexVersion(pkg, "darwin", "arm64");
  const windowsVersion = pinnedCodexVersion(pkg, "win32", "x64");
  assert.equal(pinnedCodexVersion(pkg, "darwin", "x64"), macVersion);
  assert.notEqual(macVersion, windowsVersion);
  assert.equal(windowsVersion, "0.171.0");
  assert.ok(config.includes(`#[cfg(target_os = "macos")]\npub const PINNED_CODEX_VERSION: &str = "${macVersion}";`));
  assert.ok(config.includes(`#[cfg(not(target_os = "macos"))]\npub const PINNED_CODEX_VERSION: &str = "${windowsVersion}";`));
});
