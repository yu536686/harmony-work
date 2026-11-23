import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = {
  "darwin-arm64": ["darwin-arm64", "aarch64-apple-darwin", "codex"],
  "darwin-x64": ["darwin-x64", "x86_64-apple-darwin", "codex"],
  "win32-x64": ["win32-x64", "x86_64-pc-windows-msvc", "codex.exe"],
  "win32-arm64": ["win32-arm64", "aarch64-pc-windows-msvc", "codex.exe"],
  "linux-x64": ["linux-x64", "x86_64-unknown-linux-musl", "codex"],
  "linux-arm64": ["linux-arm64", "aarch64-unknown-linux-musl", "codex"],
};

export function codexTarget(platform = process.platform, arch = process.arch) {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target) throw new Error(`Unsupported Codex sidecar target: ${platform}-${arch}`);
  return target;
}

export function codexSidecarPaths(platform = process.platform, arch = process.arch) {
  const [packageSuffix, targetTriple, binary] = codexTarget(platform, arch);
  return {
    source: resolve(
      root,
      "node_modules",
      "@openai",
      `codex-${packageSuffix}`,
      "vendor",
      targetTriple,
      "bin",
      binary,
    ),
    destination: resolve(root, "src-tauri", "resources", "codex", ...(platform === "win32" ? ["bin"] : []), binary),
  };
}

export async function stageCodexSidecar() {
  const { source, destination } = codexSidecarPaths();
  const packageJson = JSON.parse(
    await readFile(resolve(root, "package.json"), "utf8"),
  );
  const pinnedVersion = packageJson.dependencies["@openai/codex-sdk"];
  if (process.platform === "win32") {
    const packageDir = process.env.HARMONY_CODEX_WINDOWS_PACKAGE_DIR
      ? resolve(process.env.HARMONY_CODEX_WINDOWS_PACKAGE_DIR)
      : dirname(dirname(source));
    await stageWindowsCodex(packageDir, dirname(dirname(destination)), pinnedVersion);
    return;
  }
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
  if (process.platform !== "win32") await chmod(destination, 0o755);

  checkVersion(destination, pinnedVersion);
  await writeFile(resolve(dirname(destination), "VERSION"), `${pinnedVersion}\n`, "utf8");
  console.log(`Staged Codex ${pinnedVersion}: ${destination}`);
}

function checkVersion(executable, expected) {
  const version = spawnSync(executable, ["--version"], { encoding: "utf8", timeout: 45000, windowsHide: true });
  if (version.status !== 0 || version.stdout?.trim().split(/\s+/).at(-1) !== expected) {
    throw new Error(
      `Staged Codex version check failed: ${version.stdout || version.stderr || version.error || "no output"}`,
    );
  }
}

async function stageWindowsCodex(packageDir, destination, expected) {
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(resolve(parent, ".codex-stage-"));
  try {
    // Keep bin, codex-path, and codex-resources in their upstream relative layout.
    await readFile(resolve(packageDir, "codex-package.json"));
    await cp(packageDir, staging, { recursive: true });
    checkVersion(resolve(staging, "bin", "codex.exe"), expected);
    await writeFile(resolve(staging, "VERSION"), `${expected}\n`, "utf8");
    await rm(destination, { force: true, recursive: true });
    await rename(staging, destination);
    console.log(`Staged complete Windows Codex ${expected}: ${destination}`);
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  stageCodexSidecar().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
