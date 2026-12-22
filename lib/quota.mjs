// How much of each agent's allowance is left. Reading it starts no turn and spends nothing.

import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { configDirs, environment } from "./claude.mjs";
import { commandFor } from "./config.mjs";
import { connection } from "./connection.mjs";

const exec = promisify(execFile);
const command = async (name, args, options = {}) => {
  const [program, all] = commandFor(name, args);
  try {
    const pending = exec(program, all, { encoding: "utf8", timeout: 30000, ...options });
    pending.child.stdin?.end();
    return (await pending).stdout;
  } catch (err) { throw new Error(err.code === "ENOENT" ? `the ${program} command was not found` : (err.stderr || err.message).trim().split("\n")[0]); }
};
const span = (mins) => (mins === 10080 ? "week" : mins % 1440 === 0 ? `${mins / 1440} days` : mins % 60 === 0 ? `${mins / 60} hours` : `${mins} minutes`);

/** Windows are { name, leftPercent, resetsAt }; resetsAt is ISO time, or the agent's own words for it. */
export function codexWindows({ rateLimits, rateLimitsByLimitId }) {
  const limits = Object.entries(rateLimitsByLimitId ?? {});
  return (limits.length ? limits : [["codex", rateLimits]]).flatMap(([id, limit]) => [limit?.primary, limit?.secondary].filter(Boolean).map((w) => ({
    name: (id === "codex" ? "" : `${limit.limitName ?? id}, `) + span(w.windowDurationMins),
    leftPercent: 100 - w.usedPercent,
    resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
  })));
}

/** Claude Code offers these numbers only as the text of its /usage command. */
export function claudeWindows(text) {
  return text.split("\n").flatMap((line) => {
    const m = /^(?:Current )?(.+?): (\d+(?:\.\d+)?)% used\b(?:.*?\bresets (.+))?$/.exec(line.trim());
    return m ? [{ name: m[1], leftPercent: 100 - Number(m[2]), resetsAt: m[3] ?? null }] : [];
  });
}

export function agyWindows(text) {
  return text.split("\n").flatMap((line) => {
    const [group, name, left, resetsAt] = line.split("\t");
    const percent = /^(\d+(?:\.\d+)?)%$/.exec(left ?? "")?.[1];
    return percent === undefined ? [] : [{ name: `${group}, ${name.replace(/ (Limit )?Remaining$/, "").toLowerCase()}`, leftPercent: Number(percent), resetsAt: resetsAt?.trim() || null }];
  });
}

const read = {
  codex: async () => [{ windows: codexWindows(await (await connection()).request("account/rateLimits/read", {})) }],
  claude: async () => {
    const signedIn = (dir) => command("claude", ["auth", "status"], { env: environment(dir) }).then(() => true, (err) => { if (/not found/.test(err.message)) throw err; return false; });
    const accounts = await Promise.all(configDirs().map(async (dir) => {
      const account = dir.replace(os.homedir(), "~");
      if (!(await signedIn(dir))) return null;
      try {
        const out = await command("claude", ["-p", "/usage", "--output-format", "json", "--no-session-persistence"], { env: environment(dir), cwd: os.tmpdir() });
        return { account, windows: claudeWindows(JSON.parse(out).result ?? "") };
      } catch (err) { return { account, error: err.message }; }
    }));
    if (!accounts.some(Boolean)) throw new Error("not signed in; run claude auth login");
    return accounts.filter(Boolean);
  },
  agy: async () => [{ windows: agyWindows(await command("agy", ["usage"])) }],
};

/** One entry per agent and signed-in account. An agent that cannot be read reports an error instead. */
export async function quota(agent) {
  if (agent && !read[agent]) throw new Error(`agent must be one of ${Object.keys(read).join(", ")}, not ${JSON.stringify(agent)}`);
  const names = agent ? [agent] : Object.keys(read);
  const all = await Promise.all(names.map((name) => read[name]().then(
    (accounts) => accounts.map((a) => ({ agent: name, ...a, ...(a.windows?.length === 0 && { error: "no limits in the reply; its format may have changed" }) })),
    (err) => [{ agent: name, error: err.message }],
  )));
  return all.flat();
}
