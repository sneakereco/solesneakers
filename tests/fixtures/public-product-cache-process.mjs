import { spawn, execFile } from "node:child_process";
import { join } from "node:path";

const owned = new WeakMap();
export function spawnOwnedProcess(command, args, options) {
  const child = spawn(command, args, {
    ...options,
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  const state = { closed: false, error: undefined, stopping: undefined };
  state.completion = new Promise((resolve) => {
    child.once("error", (error) => {
      state.error = error;
    });
    child.once("close", (code, signal) => {
      state.closed = true;
      resolve({ code, signal });
    });
  });
  owned.set(child, state);
  return child;
}
async function bounded(promise, timeoutMs, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function stopOwnedProcess(child) {
  if (!child) return;
  const state = owned.get(child);
  if (!state) throw new Error("Refusing to terminate an unowned process");
  if (state.closed || !child.pid) return;
  if (state.stopping) return state.stopping;
  state.stopping = (async () => {
    try {
      if (process.platform === "win32") {
        await new Promise((resolve, reject) => {
          execFile(
            join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true, timeout: 5000 },
            (error) => {
              if (error && child.exitCode === null && child.signalCode === null)
                reject(error);
              else resolve();
            },
          );
        });
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
      await bounded(state.completion, 5000, "Owned process tree did not close");
    } finally {
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
  })();
  return state.stopping;
}
export async function waitForOwnedProcess(child, timeoutMs) {
  const state = owned.get(child);
  if (!state) throw new Error("Cannot wait on an unowned process");
  try {
    const result = await bounded(state.completion, timeoutMs, "Owned process timed out");
    if (state.error) throw state.error;
    return result;
  } catch (error) {
    await stopOwnedProcess(child);
    throw error;
  }
}
