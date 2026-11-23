import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { removeProbeDirectory, stopProbe } from "./codex-probe-process.mjs";

// Run against the candidate executable in a clean home. No model turns or keys.
const [binary, expectedVersion, sandbox = "workspace-write"] = process.argv.slice(2);
if (!binary || !expectedVersion || !["read-only", "workspace-write"].includes(sandbox)) {
  throw new Error("Usage: node probe-codex-app-server.mjs <codex binary> <version> [read-only|workspace-write]");
}
const executable = resolve(binary);
const root = await mkdtemp(join(tmpdir(), "harmony-codex-probe-"));
const cwd = join(root, "workspace");
const home = join(root, "home");
await mkdir(cwd);
await mkdir(home);
const env = { ...process.env, CODEX_HOME: home };
for (const key of Object.keys(env)) {
  if (/(?:api[_-]?key|token|secret|password)$/i.test(key)) delete env[key];
}
try {
  const version = spawnSync(executable, ["--version"], { encoding: "utf8", timeout: 30000, cwd, env, windowsHide: true });
  assert.equal(version.status, 0, version.stderr || String(version.error));
  assert.equal(version.stdout.trim().split(/\s+/).at(-1), expectedVersion);
} catch (error) {
  await removeProbeDirectory(root);
  throw error;
}
const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
  cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
});
let diagnostic = "";
const pending = new Map();
const closed = new Promise((done) => child.once("close", done));
const rejectPending = (error) => {
  for (const entry of pending.values()) entry.reject(error);
  pending.clear();
};
child.on("error", rejectPending);
child.stdin.on("error", rejectPending);
child.on("exit", (code) => rejectPending(new Error(`app-server exited (${code}): ${diagnostic}`)));
child.stderr.setEncoding("utf8").on("data", (chunk) => {
  diagnostic = (diagnostic + chunk).slice(-3000);
});
const lines = createInterface({ input: child.stdout });
lines.on("line", (line) => {
  let response;
  try { response = JSON.parse(line); } catch { return; }
  const entry = pending.get(response.id);
  if (!entry) return;
  pending.delete(response.id);
  if (response.error) entry.reject(new Error(JSON.stringify(response.error)));
  else entry.resolve(response.result);
});
let id = 0;
function request(method, params) {
  const requestId = ++id;
  return new Promise((resolveRequest, rejectRequest) => {
    const deadline = setTimeout(() => {
      pending.delete(requestId);
      rejectRequest(new Error(`${method} timed out: ${diagnostic}`));
    }, 15000);
    pending.set(requestId, {
      resolve: (result) => { clearTimeout(deadline); resolveRequest(result); },
      reject: (error) => { clearTimeout(deadline); rejectRequest(error); },
    });
    child.stdin.write(JSON.stringify({ id: requestId, method, params }) + "\n");
  });
}
try {
  await request("initialize", {
    clientInfo: { name: "harmony_work", title: "Harmony Work", version: "2.0.0-rc1" },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write('{"method":"initialized","params":{}}\n');
  const result = await request("thread/start", {
    cwd, sandbox, approvalPolicy: "on-request",
    approvalsReviewer: "user", ephemeral: true, personality: "pragmatic",
    threadSource: "harmony-work",
  });
  assert.ok(result.thread?.id, "thread/start did not return an ID");
  assert.equal(result.approvalPolicy, "on-request");
  const effectiveSandbox = result.sandbox?.type;
  console.log(JSON.stringify({ version: expectedVersion, platform: process.platform, handshake: true, threadStart: true, sandbox, effectiveSandbox }));
  assert.equal(effectiveSandbox, sandbox === "workspace-write" ? "workspaceWrite" : "readOnly");
} finally {
  await stopProbe(child, lines, closed);
  await removeProbeDirectory(root);
}
