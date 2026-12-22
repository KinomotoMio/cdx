// Hosts one turn of an Antigravity session over ACP; see runner.mjs.

import { connectAcp } from "./acp.mjs";
import { decider, openSession } from "./agy.mjs";
import { commandFor } from "./config.mjs";
import { hostTurn } from "./runner.mjs";

const KEEP = new Set(["agent_message_chunk", "tool_call", "tool_call_update"]);

hostTurn(({ spec, content, record, exit }) => {
  let client;
  let sessionId;
  let latest = 0;
  let over = false;

  async function finish(result) {
    if (over) return;
    over = true;
    record({ type: "result", ...result });
    await client.request("session/close", { sessionId }, 5000).catch(() => {});
    await client.close();
    exit(0);
  }
  // A prompt sent while another is running takes the turn over: agy ends the earlier one at once.
  function say(prompt) {
    const n = ++latest;
    client.request("session/prompt", { sessionId, prompt }, 0).then(
      ({ stopReason }) => { if (n === latest) finish({ stopReason }); },
      (err) => { if (n === latest) finish({ error: err.message }); },
    );
  }

  (async () => {
    client = await connectAcp(...commandFor("agy", spec.args), {
      cwd: spec.cwd,
      onUpdate: (update) => { if (sessionId && KEEP.has(update.sessionUpdate)) record({ type: "update", update }); },
      decide: decider(spec.open.mode, (title) => record({ type: "refused", title })),
    });
    const id = await openSession(client, spec.open);
    record({ type: "session", id });
    record({ type: "input", text: content.filter((b) => b.type === "text").map((b) => b.text).join("\n") });
    sessionId = id;
    say(content);
  })().catch((err) => { client?.kill(); exit(1, err.message); });

  return {
    steer(text) {
      if (over || !sessionId) return false;
      record({ type: "input", text });
      say([{ type: "text", text }]);
      return true;
    },
    stop() {
      if (over || !sessionId) return false;
      client.notify("session/cancel", { sessionId });
      setTimeout(() => finish({ stopReason: "cancelled" }), 10000).unref();
      return true;
    },
    kill: () => client?.kill(),
  };
});
