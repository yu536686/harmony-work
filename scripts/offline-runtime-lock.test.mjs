import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const lock = JSON.parse(
  await readFile(new URL("../installer/runtime-lock.json", import.meta.url), "utf8"),
);

test("offline runtime lock pins every required Windows payload to HTTPS and SHA-256", () => {
  assert.equal(lock.schemaVersion, 1);
  assert.equal(lock.platform, "win-x64");

  const required = ["node", "python", "portableGit", "wecomCli", "wecomCliWindows"];
  for (const key of required) {
    const item = lock.components[key];
    assert.ok(item, `missing ${key}`);
    assert.match(item.fileName, /\S/);
    assert.match(item.url, /^https:\/\//);
    assert.match(item.sha256, /^[a-f0-9]{64}$/i);
  }
});

test("offline runtime lock includes a fully pinned Harmony Cut wheelhouse", () => {
  assert.ok(Array.isArray(lock.pythonWheels));
  assert.ok(lock.pythonWheels.length >= 6);
  for (const wheel of lock.pythonWheels) {
    assert.match(wheel.name, /^[a-z0-9-]+$/i);
    assert.match(wheel.version, /^\d+\./);
    assert.match(wheel.fileName, /\.whl$/);
    assert.match(wheel.sha256, /^[a-f0-9]{64}$/i);
  }
});

test("Python is bundled as an isolated runtime instead of an installer executable", async () => {
  const [stageScript, engine] = await Promise.all([
    readFile(new URL("./stage-full-installer-payload.ps1", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8"),
  ]);
  assert.match(lock.components.python.fileName, /-embed-amd64\.zip$/);
  assert.match(stageScript, /python-runtime\.zip/);
  assert.match(stageScript, /--target \$SitePackages/);
  assert.match(engine, /MergePythonRuntimeFromZip\(runtimeZip, pythonRoot\)/);
  assert.doesNotMatch(engine, /InstallAllUsers=|Include_pip=1/);
});

test("Windows full installer resolves the Cargo target directory and retains PATH storage", async () => {
  const [processSource, installerScript] = await Promise.all([
    readFile(new URL("../src-tauri/src/process.rs", import.meta.url), "utf8"),
    readFile(new URL("./build-full-installer.ps1", import.meta.url), "utf8"),
  ]);

  assert.match(
    processSource,
    /if let Some\(current_path\) = std::env::var_os\("PATH"\)/,
    "the Windows PATH value must live while split_paths borrows it",
  );
  assert.match(
    installerScript,
    /Join-Path \$ProjectRoot "target"/,
    "the bootstrapper must search Cargo's repository-level target directory",
  );
  assert.match(
    installerScript,
    /\$global:LASTEXITCODE\s*=\s*0\s*\n\s*& \(Join-Path \$PSScriptRoot "fetch-offline-runtime\.ps1"\)/,
    "the full installer must not inherit a stale native exit code before fetching cached payloads",
  );
  assert.match(
    installerScript,
    /\$global:LASTEXITCODE\s*=\s*0\s*\n\s*& \(Join-Path \$PSScriptRoot "stage-full-installer-payload\.ps1"\)/,
    "the full installer must not inherit a stale native exit code before staging the payload",
  );
});

test("WPF bootstrapper opens its window for installation but exits before UI for updater preflight", async () => {
  const [appXaml, appCode] = await Promise.all([
    readFile(new URL("../installer/WorkBuddyBootstrapper/App.xaml", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/App.xaml.cs", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(appXaml, /StartupUri=/, "WPF must not show a window during preflight");
  assert.match(
    appCode,
    /if \(e\.Args\.Length == 0\) \{\s*MainWindow = new MainWindow\(\);\s*MainWindow\.Show\(\);\s*return;/,
    "launching the installer normally must still open MainWindow",
  );
  assert.match(
    appCode,
    /invocation\.CheckTarget\(\);\s*if \(invocation\.IsPreflight\) \{\s*[^\n]*WarmUpAsync[^\n]*\n\s*Shutdown\(0\);\s*return;\s*\}\s*MainWindow = new MainWindow\(invocation\.InstallDirectory\);\s*MainWindow\.Show\(\);/,
    "preflight must validate the target and exit before the full update UI opens",
  );
  assert.match(appCode, /catch \(Exception error\)[\s\S]*Shutdown\(2\);/, "failed validation must return a nonzero exit code");
});

test("WPF bootstrapper defers the large offline payload until after its window is visible", async () => {
  const [project, engine] = await Promise.all([
    readFile(
      new URL("../installer/WorkBuddyBootstrapper/WorkBuddyBootstrapper.csproj", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url),
      "utf8",
    ),
  ]);

  assert.match(
    project,
    /<EmbeddedResource Include="\$\(PayloadArchive\)" LogicalName="WorkBuddyBootstrapper\.PayloadArchive"/,
    "the payload must be embedded as one archive instead of extracted before WPF starts",
  );
  assert.doesNotMatch(
    project,
    /IncludeAllContentForSelfExtract>true/,
    "self-extracting all content blocks the installer window behind the large payload extraction",
  );
  assert.match(
    engine,
    /GetManifestResourceStream\("WorkBuddyBootstrapper\.PayloadArchive"\)/,
    "the installer must materialize the embedded payload only after the user starts installation",
  );
});

test("WPF bootstrapper shows readiness before installation and exits after launch", async () => {
  const [window, code] = await Promise.all([
    readFile(new URL("../installer/WorkBuddyBootstrapper/MainWindow.xaml", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/MainWindow.xaml.cs", import.meta.url), "utf8"),
  ]);

  assert.match(window, /Content="正在加载…" IsEnabled="False"/);
  assert.match(code, /Loaded \+= Window_Loaded/);
  assert.match(code, /WarmUpAsync\(CancellationToken\.None\)/);
  assert.match(code, /Application\.Current\.Shutdown\(\)/);
  assert.match(code, /_installCancellation\?\.Cancel\(\)/);
  assert.match(code, /_closeAfterCancellation/);
});

test("installer close control receives title-bar clicks and legal links open externally", async () => {
  const [window, code, engine] = await Promise.all([
    readFile(new URL("../installer/WorkBuddyBootstrapper/MainWindow.xaml", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/MainWindow.xaml.cs", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8"),
  ]);
  assert.match(window, /WindowChrome\.IsHitTestVisibleInChrome="True"/);
  assert.match(window, /NavigateUri="https:\/\/www\.harmonywork\.com\.cn\/legal\/terms"/);
  assert.match(window, /NavigateUri="https:\/\/www\.harmonywork\.com\.cn\/legal\/privacy"/);
  assert.match(window, /x:Name="TermsCheckBox"[^>]*IsChecked="False"/);
  assert.match(code, /RequestNavigateEventArgs/);
  assert.match(code, /UseShellExecute = true/);
  assert.match(engine, /process\.Kill\(entireProcessTree: true\)/);
  assert.match(engine, /await Task\.Run\(\(\) => InstallNode\(payloadRoot\), cancellationToken\)/);
  assert.match(engine, /await Task\.Run\(\(\) => InstallWeComCli\(payloadRoot\), cancellationToken\)/);
});

test("full installer reuses managed runtimes and reports generic user-facing progress", async () => {
  const engine = await readFile(
    new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url),
    "utf8",
  );

  assert.match(engine, /if \(!HasNodeRuntime\(\)\) await Task\.Run\(\(\) => InstallNode\(payloadRoot\), cancellationToken\)/);
  assert.match(engine, /if \(!await HasHealthyPythonRuntimeAsync\(cancellationToken\)\) await InstallPythonAsync/);
  assert.match(engine, /if \(!HasGitRuntime\(\)\) await InstallPortableGitAsync/);
  assert.match(engine, /if \(!HasWeComCliRuntime\(\)\) await Task\.Run\(\(\) => InstallWeComCli\(payloadRoot\), cancellationToken\)/);
  assert.match(engine, /"正在配置必要组件", ""/);
  assert.match(engine, /CopyPayloadArchiveAsync/);
  assert.match(engine, /ExtractPayloadArchiveAsync/);
});

test("existing Python must import all required modules before the full installer skips repair", async () => {
  const engine = await readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8");
  assert.match(engine, /async Task<bool> HasHealthyPythonRuntimeAsync/);
  assert.match(engine, /await VerifyPythonRuntimeAsync\(cancellationToken\)/);
  assert.match(engine, /import cv2, numpy, starlette, uvicorn, pydantic, imageio_ffmpeg/);
  assert.match(engine, /CancelAfter\(TimeSpan.FromSeconds\(30\)\)/);
  assert.doesNotMatch(engine, /DeleteDirectory\(_runtimeRoot\)/);
});

test("full installer bundles the deep uninstaller and exposes an installed entry", async () => {
  const [build, stage, engine, cleanup] = await Promise.all([
    readFile(new URL("./build-full-installer.ps1", import.meta.url), "utf8"),
    readFile(new URL("./stage-full-installer-payload.ps1", import.meta.url), "utf8"),
    readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8"),
    readFile(new URL("../installer/HarmonyWorkUninstaller/UninstallEngine.cs", import.meta.url), "utf8"),
  ]);
  assert.ok(build.indexOf("build-uninstaller.ps1") < build.indexOf("stage-full-installer-payload.ps1"));
  assert.match(stage, /Harmony-Work-Uninstaller\.exe/);
  assert.match(engine, /InstallDeepUninstaller\(payloadRoot\)/);
  assert.match(engine, /卸载 Harmony Work\.lnk/);
  assert.match(cleanup, /卸载 Harmony Work\.lnk/);
});

test("Windows release metadata and full installer stay aligned without widening the light installer", async () => {
  const [packageJson, packageLock, tauriConfig, cargoToml, project, engine, stageScript, buildScript, cargoLock, uninstaller, lightScript] =
    await Promise.all([
      readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../package-lock.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8").then(JSON.parse),
      readFile(new URL("../src-tauri/Cargo.toml", import.meta.url), "utf8"),
      readFile(new URL("../installer/WorkBuddyBootstrapper/WorkBuddyBootstrapper.csproj", import.meta.url), "utf8"),
      readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8"),
      readFile(new URL("./stage-full-installer-payload.ps1", import.meta.url), "utf8"),
      readFile(new URL("./build-full-installer.ps1", import.meta.url), "utf8"),
      readFile(new URL("../src-tauri/Cargo.lock", import.meta.url), "utf8"),
      readFile(new URL("../installer/HarmonyWorkUninstaller/HarmonyWorkUninstaller.csproj", import.meta.url), "utf8"),
      readFile(new URL("./build-light-installer.ps1", import.meta.url), "utf8"),
    ]);

  assert.equal(packageJson.name, "harmony-work");
  assert.equal(packageJson.version, "2.2.1-rc4");
  assert.equal(packageLock.version, packageJson.version);
  assert.equal(packageLock.packages[""].version, packageJson.version);
  assert.equal(tauriConfig.productName, "Harmony Work");
  assert.equal(tauriConfig.mainBinaryName, "harmony-work");
  assert.equal(tauriConfig.version, packageJson.version);
  assert.equal(tauriConfig.identifier, "com.harmony.xiaoheng-workbuddy");
  assert.match(cargoToml, /name = "harmony-work"/);
  assert.equal(cargoToml.match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1], packageJson.version);
  assert.match(cargoToml, /default-run = "harmony-work"/);
  assert.match(project, /<AssemblyName>Harmony-Work-Setup<\/AssemblyName>/);
  assert.equal(project.match(/<Version>([^<]+)<\/Version>/)?.[1], packageJson.version);
  assert.equal(cargoLock.match(/\[\[package\]\]\s*name = "harmony-work"\s*version = "([^"]+)"/)?.[1], packageJson.version);
  assert.equal(uninstaller.match(/<Version>([^<]+)<\/Version>/)?.[1], packageJson.version);
  assert.match(lightScript, /Expected a supported Harmony Work 1\.1 or 2\.1 release/);
  assert.match(engine, /private const string ProductName = "Harmony Work"/);
  assert.match(engine, /private const string ApplicationExecutable = "harmony-work\.exe"/);
  assert.match(stageScript, /app\\harmony-work-setup\.exe/);
  assert.match(
    stageScript,
    /\[PSCustomObject\]@\{ version = \$Version; files = @\(\$Files\) \}/,
    "the staged payload manifest must inherit the formal release version",
  );
  assert.equal(buildScript.match(/\[string\]\$Version\s*=\s*"([^"]+)"/)?.[1], packageJson.version);
  assert.match(buildScript, /Harmony-Work-\$Version-x64-setup\.exe/);
});

test("the formal installer refreshes the alpha payload without removing user state", async () => {
  const [engine, buildScript, packageJson] = await Promise.all([
    readFile(new URL("../installer/WorkBuddyBootstrapper/InstallerEngine.cs", import.meta.url), "utf8"),
    readFile(new URL("./build-full-installer.ps1", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8").then(JSON.parse),
  ]);

  assert.match(
    engine,
    /"installer-cache",\s*InstallerVersion,\s*"payload"/,
    "payload cache identity must be based on the installer manifest version",
  );
  assert.match(
    engine,
    /PayloadManifestMatchesInstallerVersionAsync\(root, cancellationToken\)/,
    "a cached payload must be reused only when its manifest matches the official installer",
  );
  assert.match(
    engine,
    /manifest\.Version\.Equals\(InstallerVersion, StringComparison\.Ordinal\)/,
    "1.3.0-alpha.2 must not be treated as newer than the formal 1.0.9 manifest",
  );
  assert.doesNotMatch(
    engine,
    /(?:Version\.Compare(?:To)?|CompareTo\(|System\.Version|SemanticVersion)/,
    "the installer must not use numeric version ordering to skip the formal build",
  );
  assert.doesNotMatch(
    engine,
    /DeleteDirectory\(_runtimeRoot\)/,
    "installer upgrades must retain the managed runtime root",
  );
  assert.match(
    engine,
    /DeleteDirectory\(root\)/,
    "only the stale installer payload cache may be replaced",
  );
  assert.equal(
    buildScript.match(/\[string\]\$Version\s*=\s*"([^"]+)"/)?.[1],
    packageJson.version,
    "the release build must emit the formal installer filename by default",
  );
});
