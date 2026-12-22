// A small client for the Agent Client Protocol: JSON-RPC over the agent's stdin and stdout.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/**
 * Start an ACP agent and initialize it. `onUpdate(update)` receives session updates, and
 * `decide(request)` returns the option to answer a permission request with, or null to refuse.
 */
export async function connectAcp(command, args, { cwd, onUpdate = () => {}, decide = () => null }) {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  let nextId = 1;
  let stderr = "";
  let gone = null;
  const closed = new Promise((resolve) => {
    const end = (message) => {
      if (gone) return;
      gone = new Error(message);
      for (const { reject } of pending.values()) reject(gone);
      pending.clear();
      resolve();
    };
    child.on("error", (err) => end(err.code === "ENOENT" ? `the ${command} command was not found` : err.message));
    child.on("close", (code) => end(stderr.trim() || `${command} exited with code ${code}`));
  });
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  child.stdin.on("error", () => {});
  const write = (message) => { if (!gone) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); };

  createInterface({ input: child.stdout }).on("line", (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method === "session/update") return onUpdate(msg.params.update, msg.params.sessionId);
    if (msg.method === "session/request_permission") {
      const option = decide(msg.params) ?? msg.params.options?.find((o) => o.kind === "reject_once");
      return write({ id: msg.id, result: { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } } });
    }
    if (msg.method) return msg.id != null && write({ id: msg.id, error: { code: -32601, message: `${msg.method} is not supported` } });
    const call = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) call?.reject(new Error(`${call.method}: ${msg.error.data?.message ?? msg.error.message}`));
    else call?.resolve(msg.result ?? {});
  });

  /** timeoutMs 0 waits for as long as the agent runs. */
  const request = (method, params, timeoutMs = 60000) => new Promise((resolve, reject) => {
    if (gone) return reject(gone);
    const id = nextId++;
    const timer = timeoutMs && setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no reply within ${timeoutMs / 1000}s`)); }, timeoutMs);
    const settle = (fn) => (value) => { clearTimeout(timer); fn(value); };
    pending.set(id, { method, resolve: settle(resolve), reject: settle(reject) });
    write({ id, method, params });
  });
  const kill = () => child.kill("SIGTERM");
  async function close() {
    child.stdin.end();
    const timer = setTimeout(kill, 5000);
    await closed;
    clearTimeout(timer);
  }

  try {
    const { protocolVersion } = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "feat", version: "0" } }, 30000);
    if (protocolVersion !== 1) throw new Error(`${command} speaks ACP version ${protocolVersion}; feat supports version 1`);
  } catch (err) { kill(); throw err; }
  return { request, notify: (method, params) => write({ method, params }), close, kill };
}
