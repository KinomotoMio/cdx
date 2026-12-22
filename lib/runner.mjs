// What every turn runner shares: its files, its requests from feat, and how it ends.
// Usage: node <agent>-runner.mjs <run dir> <turn number>; turns.mjs describes the files.

import fs from "node:fs";
import path from "node:path";

/** `start` launches the agent and returns { steer(text), stop() }, each false once the turn is over, and kill(). */
export function hostTurn(start) {
  const [dir, turn] = process.argv.slice(2);
  const at = (suffix) => path.join(dir, `${turn}.${suffix}`);
  const { content, ...spec } = JSON.parse(fs.readFileSync(at("json"), "utf8"));
  fs.writeFileSync(at("json"), JSON.stringify(spec)); // the message now lives in the agent's own history
  const record = (event) => fs.appendFileSync(at("jsonl"), JSON.stringify(event) + "\n");
  record({ type: "feat", pid: process.pid, at: Date.now() });

  let stopped = false;
  let poll;
  const exit = (code, message = "") => {
    clearInterval(poll);
    record({ type: "feat", exit: code, stopped, stderr: message.trim(), at: Date.now() });
    process.exit(0);
  };
  const agent = start({ spec, content, record, exit });
  process.on("SIGTERM", () => agent.kill());

  let offset = 0;
  poll = setInterval(() => {
    let text;
    try { text = fs.readFileSync(at("in.jsonl"), "utf8"); } catch { return; }
    const end = text.lastIndexOf("\n") + 1;
    const lines = text.slice(offset, end).split("\n").filter(Boolean);
    offset = end;
    for (const line of lines) {
      const { id, op, text: words } = JSON.parse(line);
      const ok = op === "stop" ? agent.stop() : agent.steer(words);
      if (op === "stop" && ok) stopped = true;
      record({ type: "feat", ack: id, op, ok });
    }
  }, 100);
}
