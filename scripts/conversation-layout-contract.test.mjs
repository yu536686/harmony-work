import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function readProjectFile(relativePath) {
  return readFile(path.join(projectRoot, relativePath), "utf8");
}

test("conversation workbench keeps an output list and bounded preview tabs inside its panel", async () => {
  const [css, panel] = await Promise.all([
    readProjectFile("src/components/Chat/ConversationExperience.css"),
    readProjectFile("src/components/Chat/WorkbenchPanel.tsx"),
  ]);

  assert.match(panel, /workbench-output-list/);
  assert.match(panel, /workbench-preview-tabs/);
  assert.match(css, /\.workbench-output-list\s*\{[\s\S]*?display:\s*grid;/);
  assert.match(css, /\.workbench-preview-tab\s*\{[\s\S]*?max-width:\s*180px;/);
  assert.match(css, /\.workbench-preview-tab span\s*\{[\s\S]*?text-overflow:\s*ellipsis;/);
  assert.match(css, /\.workbench-log-command\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/);
  assert.match(css, /\.workbench-log-list pre\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/);
  assert.match(css, /\.workbench-summary li span,[\s\S]*?\.workbench-log-title strong\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?overflow-wrap:\s*anywhere;/);
});

test("conversation annotation and narrow workbench rules remain bounded", async () => {
  const [css, runtime] = await Promise.all([
    readProjectFile("src/components/Chat/ConversationExperience.css"),
    readProjectFile("src-tauri/src/codex_runtime/service.rs"),
  ]);

  assert.match(css, /\.annotation-popover\s*\{[\s\S]*?width:\s*min\(248px,\s*calc\(100% - 16px\)\)/);
  assert.match(css, /@media \(width < 980px\)\s*\{[\s\S]*?\.workbench-panel\s*\{[\s\S]*?width:\s*min\(440px,\s*92vw\)(?:\s*!important)?;[\s\S]*?min-width:\s*0(?:\s*!important)?;/);
  assert.match(runtime, /const MAX_ANNOTATION_ITEMS:\s*usize\s*=\s*20;/);
});

test("approval overlays stay above the composer and workbench", async () => {
  const [chatCss, experienceCss] = await Promise.all([
    readProjectFile("src/components/Chat/Chat.css"),
    readProjectFile("src/components/Chat/ConversationExperience.css"),
  ]);

  const composerZIndex = Number(chatCss.match(/\.input-area\s*\{[\s\S]*?z-index:\s*(\d+);/)?.[1]);
  const permissionZIndex = Number(chatCss.match(/\.permission-overlay\s*\{[\s\S]*?z-index:\s*(\d+);/)?.[1]);
  const workbenchZIndex = Number(experienceCss.match(/@media \(width < 980px\)\s*\{[\s\S]*?\.workbench-panel\s*\{[\s\S]*?z-index:\s*(\d+);/)?.[1]);

  assert.ok(composerZIndex > 0, "composer must declare a stacking level");
  assert.ok(workbenchZIndex > composerZIndex, "narrow workbench must cover the composer when open");
  assert.ok(permissionZIndex > workbenchZIndex, "permission overlay must stay above the workbench and composer");
});

test("conversation keeps its last card above the measured composer", async () => {
  const [chat, css] = await Promise.all([
    readProjectFile("src/components/Chat/index.tsx"),
    readProjectFile("src/components/Chat/Chat.css"),
  ]);

  assert.match(chat, /ResizeObserver/);
  assert.match(chat, /--composer-clearance/);
  assert.match(css, /\.messages-area\s*\{[\s\S]*?padding-bottom:\s*max\([^;]*var\(--composer-clearance/);
});

test("Mac and Windows share conversation layout and live execution motion", async () => {
  const [spatial, mac] = await Promise.all([
    readProjectFile("src/themes/spatialStudio.css"),
    readProjectFile("src/macos.css"),
  ]);
  const desktop = ':is([data-platform="windows"], [data-platform="macos"])';
  for (const selector of [
    ".spatial-composer-card", ".message-user", ".execution-timeline.is-running",
    ".execution-ticker-item", ".execution-drawer-body", ".siri-fluid-orb-ring",
  ]) {
    assert.ok(spatial.includes(`${desktop} ${selector}`), `${selector} is desktop conversation UI`);
  }
  assert.ok(spatial.split("@media (prefers-reduced-motion: reduce)").at(-1).includes(`${desktop} .siri-fluid-orb-ring`));
  assert.match(mac, /\[data-platform="macos"\] \.chat-layout\s*\{[\s\S]*?--spatial-font-display:\s*var\(--font\)/);
  assert.match(spatial, /\[data-platform="windows"\] \.window-titlebar\.spatial-titlebar/);
});

test("Windows keeps the purple new-chat button separate from light navigation item states", async () => {
  const css = await readProjectFile("src/themes/spatialStudio.css");
  assert.match(css, /\[data-color-mode="light"\] \.nav-item:not\(\.spatial-new-chat-cta\):hover/);
  assert.match(css, /\[data-color-mode="light"\] \.nav-item:not\(\.spatial-new-chat-cta\)\.active/);
  assert.match(css, /\.spatial-new-chat-cta \{[^}]*background: linear-gradient[^}]*color: #ffffff/);
});

test("Windows workbench opens as a sibling, expands the native window and uses only current-session artifacts", async () => {
  const [shared, shell, chat] = await Promise.all([
    readProjectFile("src/components/Chat/ConversationExperience.css"),
    readProjectFile("src-tauri/src/windows_native_shell.rs"),
    readProjectFile("src/components/Chat/index.tsx"),
  ]);
  assert.match(shared, /\[data-platform="windows"\] \.workbench-panel\s*\{[^}]*position: relative[^}]*calc\(100% - 428px\)/);
  assert.match(shell, /fn set_windows_workbench_open/);
  assert.match(chat, /useWindowsWorkbenchWindow\(visible && workbenchOpen, workbenchWidth\)/);
  assert.match(chat, /!isDraft && displaySessionId === artifactSnapshot\?\.sessionId/);
});

test("browser and updater IPC remain available after attaching an additional webview", async () => {
  const [browser, updater, bootstrap, platform, mainWindow] = await Promise.all([
    readProjectFile("src-tauri/src/commands/workbench_browser.rs"),
    readProjectFile("src-tauri/src/updater/mod.rs"),
    readProjectFile("src-tauri/src/app/bootstrap.rs"),
    readProjectFile("src-tauri/src/commands/platform/window.rs"),
    readProjectFile("src-tauri/src/app/main_window.rs").catch(() => ""),
  ]);
  for (const command of ["sync_workbench_browser", "control_workbench_browser", "open_workbench_browser"]) {
    assert.match(browser, new RegExp(`fn ${command}\\(\\s*main: tauri::Webview[,)]`));
  }
  for (const command of ["update_status", "update_check", "update_install", "update_cancel", "update_set_channel"]) {
    assert.match(updater, new RegExp(`fn ${command}\\(\\s*window: tauri::Webview[,)]`));
  }
  assert.match(mainWindow, /app\.get_window\("main"\)/);
  assert.match(platform, /main_window::get\(/);
  assert.match(bootstrap, /"tray_show" => \{\s*if let Some\(main\) = super::main_window::get\(app\)/);
  assert.match(updater, /main_window::get\(app\)\.is_none\(\)/);
});
