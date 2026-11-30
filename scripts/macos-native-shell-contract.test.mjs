import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = (relative) => readFile(path.join(root, relative), "utf8");

test("macOS native shell is compiled only for macOS", async () => {
  const [manifest, build, bridge, native] = await Promise.all([
    source("src-tauri/Cargo.toml"),
    source("src-tauri/build.rs"),
    source("src-tauri/src/mac_native_shell.rs"),
    source("src-tauri/native/HWNativeShell.m"),
  ]);
  assert.match(manifest, /cfg\(target_os = "macos"\)'.build-dependencies/);
  assert.match(manifest, /\[profile\.release\.build-override\]\s*strip = "none"/);
  assert.match(build, /cfg\(target_os = "macos"\)/);
  assert.match(build, /HWNativeShell\.m/);
  assert.match(bridge, /cfg\(target_os = "macos"\)/);
  assert.match(native, /NSToolbar/);
  assert.match(native, /NSGlassEffectView/);
  assert.match(native, /NSVisualEffectView/);
  assert.match(native, /NSClassFromString\(@"NSGlassEffectView"\)/);
  assert.doesNotMatch(native, /@available/);
  assert.match(native, /window\.appearance = appearance/);
  assert.match(native, /NSPopover/);
  assert.match(native, /effectIsInteractive/);
  assert.match(native, /accessibilityDisplayShouldReduceMotion/);
  assert.match(native, /accessibilityDisplayShouldReduceTransparency/);
  assert.match(bridge, /show_macos_dropdown/);
  assert.match(bridge, /close_macos_dropdown/);
  assert.match(bridge, /update_macos_dropdown/);
  assert.match(bridge, /show_macos_menu/);
  assert.match(bridge, /show_macos_annotation/);
  assert.match(bridge, /show_macos_info/);
  assert.match(bridge, /close_macos_info/);
  assert.match(native, /NSMenu/);
  assert.match(native, /NSTextView/);
  assert.match(native, /HWInfoController/);
});

test("macOS sidebar and toolbar actions reuse React navigation", async () => {
  const [app, css, config] = await Promise.all([
    source("src/App.tsx"),
    source("src/macos.css"),
    source("src-tauri/tauri.macos.conf.json"),
  ]);
  assert.match(app, /harmony:native-toggle-sidebar/);
  assert.match(app, /harmony:native-new-chat/);
  assert.match(app, /set_macos_shell_state/);
  assert.match(app, /dark: colorMode === "dark"/);
  assert.match(css, /data-platform="macos"/);
  assert.match(css, /prefers-reduced-transparency/);
  assert.match(css, /prefers-reduced-motion/);
  assert.doesNotMatch(config, /"windowEffects"/);
});

test("Mac navigation uses a persistent native glass track and selection while the generic menu filter stays on Windows", async () => {
  const [app, bridge, native, hook] = await Promise.all([
    source("src/App.tsx"),
    source("src-tauri/src/mac_native_shell.rs"),
    source("src-tauri/native/HWNativeShell.m"),
    source("src/navigation/macSidebarGlass.ts"),
  ]);
  assert.match(app, /if \(!IS_WINDOWS\) return;\s+const suppressGenericContextMenu/);
  assert.match(app, /data-mac-nav-current/);
  assert.match(hook, /invoke<boolean>\("set_macos_sidebar_glass"/);
  assert.match(bridge, /fn set_macos_sidebar_glass/);
  assert.match(native, /NSClassFromString\(@"NSGlassEffectContainerView"\)/);
  assert.match(native, /selection\.animator/);
  assert.match(native, /accessibilityDisplayShouldReduceMotion/);
});

test("Mac light theme shares a white native canvas without a reserved draft header", async () => {
  const [css, native] = await Promise.all([
    source("src/macos.css"),
    source("src-tauri/native/HWNativeShell.m"),
  ]);
  assert.match(css, /\[data-platform="macos"\]\[data-color-mode="light"\]\[data-theme\] \{\s*--bg-primary: #ffffff;/);
  assert.match(css, /\.chat-main\.is-draft \.chat-topbar \{\s*position: absolute;/);
  assert.match(css, /\.chat-topbar:not\(:has\(\.chat-workbench-toggle\)\) \{ display: none; \}/);
  assert.match(native, /window\.backgroundColor = dark[\s\S]*?: NSColor\.whiteColor;/);
});
