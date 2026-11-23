import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { removeProbeDirectory, stopProbe } from "./codex-probe-process.mjs";

const [binary, mode] = process.argv.slice(2);
if (!binary || (mode && mode !== "--live")) {
  throw new Error("Usage: node probe-codex-alpha-search.mjs <codex binary> [--live]");
}

const live = mode === "--live";
const key = live ? process.env.DEEPSEEK_API_KEY?.trim() : "local-fixture-key";
if (!key) throw new Error("DEEPSEEK_API_KEY is required for the official live test");
const root = await mkdtemp(join(tmpdir(), "harmony-alpha-search-"));
const home = join(root, "home");
const workspace = join(root, "workspace");
const query = "Harmony Alpha Search fixture";
const source = live ? "https://api-docs.deepseek.com/" : "https://example.com/harmony-search-fixture";
let searchRequests = 0;
const modelRequests = [];
const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
const created = (id) => ({ type: "response.created", response: { id } });
const completed = (id) => ({ type: "response.completed", response: { id, usage } });
const server = live ? null : createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.method === "POST" && req.url === "/v1/alpha/search") {
    if (!Buffer.concat(chunks).toString().includes(query) || req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(400).end();
      return;
    }
    searchRequests++;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      encrypted_output: "fixture",
      output: `Harmony search fixture result: ${source}`,
      results: [{ type: "text_result", ref_id: "turn0search0", url: source, title: "Fixture", snippet: "Fixture result" }],
    }));
  } else if (req.method === "POST" && req.url === "/v1/responses") {
    modelRequests.push(JSON.parse(Buffer.concat(chunks).toString()));
    const first = modelRequests.length === 1;
    const id = first ? "resp-1" : "resp-2";
    const item = first
      ? { type: "function_call", call_id: "web-fixture-1", namespace: "web", name: "run", arguments: JSON.stringify({ search_query: [{ q: query }] }) }
      : { type: "message", role: "assistant", id: "msg-1", content: [{ type: "output_text", text: `Fixture result: ${source}` }] };
    const events = [created(id), { type: "response.output_item.done", item }, completed(id)];
    res.writeHead(200, { "content-type": "text/event-stream" }).end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  } else {
    res.writeHead(404).end();
  }
});

try {
  await mkdir(home);
  await mkdir(workspace);
  let base = "https://api.deepseek.com";
  let model = "deepseek-flash";
  const provider = live ? "deepseek" : "fixture";
  let catalog = "";
  if (server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}/v1`;
    model = "mock-model";
  } else {
    const models = JSON.parse(await readFile(new URL("../src-tauri/resources/workbuddy-models.json", import.meta.url), "utf8")).models;
    const flash = models.find((entry) => entry.slug === "deepseek-v4-flash");
    await writeFile(join(home, "models.json"), JSON.stringify({ models: [{ ...flash, slug: model, minimal_client_version: "0.164.0" }] }));
    catalog = `model_catalog_json = ${JSON.stringify(join(home, "models.json").replaceAll("\\", "/"))}\n`;
  }
  await writeFile(join(home, "config.toml"), `model = "${model}"
model_provider = "${provider}"
approval_policy = "never"
suppress_unstable_features_warning = true
${catalog}[features]
standalone_web_search = true
[model_providers.${provider}]
name = "Alpha Search probe"
base_url = "${base}"
env_key = "DEEPSEEK_API_KEY"
wire_api = "responses"
supports_standalone_web_search = true
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
`);
  const env = { ...process.env, CODEX_HOME: home, DEEPSEEK_API_KEY: key };
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  const start = Date.now();
  const child = spawn(resolve(binary), ["app-server", "--listen", "stdio://"], {
    cwd: workspace, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  let errorOutput = "";
  const events = [];
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  child.stderr.setEncoding("utf8").on("data", (chunk) => { errorOutput = (errorOutput + chunk).slice(-2000); });
  let nextId = 0;
  let finish;
  let activeTurnId;
  function send(value) { child.stdin.write(`${JSON.stringify(value)}\n`); }
  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  }
  function checkFinished() {
    const matchingTurn = events.find((event) => event.method === "turn/completed" && event.params?.turn?.id === activeTurnId);
    if (matchingTurn) finish?.(matchingTurn.params.turn);
  }
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id != null) {
      send({ id: message.id, error: { code: -32601, message: "Probe does not approve tools or request credentials" } });
    } else if (message.method) {
      events.push(message);
      checkFinished();
    } else if (pending.has(message.id)) {
      const reply = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reply.reject(new Error(JSON.stringify(message.error)));
      else reply.resolve(message.result);
    }
  });
  const turn = async () => {
    await request("initialize", {
      clientInfo: { name: "harmony_work", title: "Harmony Work", version: "2.0.0-rc1" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized", params: {} });
    const { thread } = await request("thread/start", { cwd: workspace, model, modelProvider: provider,
      sandbox: "read-only", approvalPolicy: "never", ephemeral: true });
    const outcome = await request("turn/start", {
      threadId: thread.id,
      input: [{ type: "text", text: live
        ? "Use native web search once to find the official DeepSeek Search and Fetch API documentation. Reply with the official URL and a one-sentence description."
        : "Search the web using the native search tool." }],
    });
    activeTurnId = outcome.turn.id;
    return await new Promise((resolve) => { finish = resolve; checkFinished(); });
  };
  let timeout;
  try {
    const outcome = await Promise.race([
      turn(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`Probe timed out (${modelRequests.length} model calls, ${searchRequests} searches)`)), live ? 120000 : 65000);
        child.once("error", reject);
        child.stdin.once("error", reject);
        child.once("exit", (code) => reject(new Error(`Codex exited (${code}): ${errorOutput}`)));
      }),
    ]);
    assert.equal(outcome.status, "completed", JSON.stringify(outcome.error));
  } catch (error) {
    throw new Error(String(error).replaceAll(key, "[redacted]"));
  } finally {
    clearTimeout(timeout);
    await stopProbe(child, lines, closed);
  }
  if (!live) {
    assert.equal(searchRequests, 1, "expected one native /v1/alpha/search call");
    assert.equal(modelRequests.length, 2, "expected search results to flow back into a second model request");
    assert.ok(JSON.stringify(modelRequests[1]).includes(source), "model request must contain the fetched result");
  }
  assert.ok(events.some((event) => event.method === "item/completed" && event.params?.item?.type === "webSearch"),
    "expected native web_search completion event");
  assert.ok(events.some((event) => event.method === "item/completed" && event.params?.item?.type === "agentMessage" && event.params.item.text?.includes(source)),
    "expected final answer with a source URL");
  console.log(JSON.stringify({ mode: live ? "deepseek-live" : "local-fixture", source, durationMs: Date.now() - start }));
} finally {
  if (server) await new Promise((done) => { server.close(done); server.closeAllConnections(); });
  await removeProbeDirectory(root);
}
