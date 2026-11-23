import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";

export async function stopProbe(child, lines, closed) {
  child.stdin.end();
  let timer;
  const graceful = await Promise.race([
    closed.then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), 2000); }),
  ]);
  clearTimeout(timer);
  if (!graceful && child.pid && child.exitCode === null && child.signalCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore", windowsHide: true, timeout: 8000,
      });
    }
    child.kill();
  }
  lines.close();
  child.stdin.destroy();
  child.stdout.destroy();
  child.stderr.destroy();
}

export async function removeProbeDirectory(root) {
  try {
    await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  } catch (error) {
    if (process.platform !== "win32" || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
    console.warn(`Windows still holds the isolated probe directory: ${root}`);
  }
}
