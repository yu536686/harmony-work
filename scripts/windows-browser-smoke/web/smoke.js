const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const steps = [];
const requireState = (ok, message) => { if (!ok) throw new Error(message); steps.push(message); };
const waitUntil = async (read, test, name) => {
  for (let retry = 0; retry < 80; retry++) {
    const result = await read();
    if (test(result)) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Timeout: " + name);
};
const run = async () => {
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  const url = await invoke("fixture_address");
  const state = tab => invoke("native_state", { tab });
  const surface = (tab, x, y, width, height) => invoke("sync_workbench_browser", {
    surface: { tab, url, bounds: { x, y, width, height } },
  });
  const hide = () => invoke("sync_workbench_browser", { surface: null });
  const events = [];
  await listen("workbench-browser-event", e => events.push(e.payload));
  requireState(await invoke("legacy_window") === "main", "Legacy window command works before adding a child");
  await surface(a, 320, 100, 390, 300);
  await waitUntil(() => events, rows => rows.some(e => e.tab === a && e.error === null && e.title === "Harmony Native Test"), "top-level only website loads");
  requireState((await state(a)).visible, "First native tab rendered");
  let rejected = "";
  try { await invoke("legacy_window"); } catch (error) { rejected = String(error); }
  requireState(rejected.includes("current webview is not a WebviewWindow"), "Old command signature reproduces rc3 failure after first tab");
  await invoke("resize_main");
  await surface(a, 510, 146, 565, 432);
  const moved = await waitUntil(() => state(a), x => x?.bounds.join() === "510,146,565,432", "native bounds follow host resize");
  requireState(moved.visible, "Visible native tab follows resized window");
  await hide();
  await waitUntil(() => state(a), x => x?.visible === false, "switch off browser hides native view");
  steps.push("Leaving browser hides native child");
  await surface(b, 450, 120, 640, 430);
  await waitUntil(() => state(b), x => x?.visible === true, "second tab visible");
  await surface(a, 450, 120, 640, 430);
  await waitUntil(() => state(b), x => x?.visible === false, "previous tab hidden");
  requireState((await state(a)).visible, "Switching between native tabs shows only the selected page");
  await invoke("control_workbench_browser", { tab: a, control: "close" });
  await waitUntil(() => state(a), x => x === null, "native view detached on close");
  steps.push("Closing tab releases native view");
};
run().then(() => invoke("report", { result: { ok: true, steps } }))
  .catch(error => invoke("report", { result: { ok: false, steps, error: String(error) } }));
