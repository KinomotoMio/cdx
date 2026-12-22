// The user's settings for feat, in ~/.feat/config.json: one section per agent, every key optional.
//   { "codex":  { "mode": "workspace-write" },
//     "claude": { "mode": "auto", "configDirs": ["~/work-account"], "allowAccountSwitch": true },
//     "agy":    { "command": ["my-wrapper", "agy"] } }
//   mode                 what new threads may do unasked, in the agent's own words
//   command              what to run instead of the agent's usual command, with leading arguments
//   configDirs           more Claude Code configuration directories, one per account
//   allowAccountSwitch   let another signed-in Claude Code account continue a thread when its own cannot

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOME } from "./store.mjs";

export const CONFIG = path.join(HOME, "config.json");

/** Each agent's own names, without the modes that wait for a person to approve things. */
const MODES = {
  codex: ["read-only", "workspace-write", "approve-for-me", "danger-full-access"],
  claude: ["plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions"],
  agy: ["plan", "accept-edits", "auto"],
};
// What `sandbox: "write"` in a script stands for: write in the directory, and nothing beyond it.
const SANDBOXED = { codex: "workspace-write", claude: "acceptEdits", agy: "accept-edits" };

function check(agent, mode, where) {
  if (!MODES[agent].includes(mode)) throw new Error(`${where}: ${JSON.stringify(mode)} is not a mode ${agent} can run unattended in; use ${MODES[agent].join(", ")}`);
  return mode;
}

const list = (value) => Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string" && v);
const SHARED = { mode: null, command: [list, "an array of strings, the program first"] };
const KEYS = {
  codex: SHARED,
  claude: { ...SHARED, configDirs: [(v) => Array.isArray(v) && (!v.length || list(v)), "an array of paths"], allowAccountSwitch: [(v) => typeof v === "boolean", "true or false"] },
  agy: SHARED,
};

/** One agent's section. The whole file is checked, so that a typo never silently does nothing. */
export function settings(agent) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(CONFIG, "utf8")); }
  catch (err) { if (err.code !== "ENOENT") throw new Error(`cannot read ${CONFIG}: ${err.message}`); }
  const object = (v) => v && typeof v === "object" && !Array.isArray(v);
  if (!object(raw)) throw new Error(`${CONFIG} must contain an object`);
  for (const [name, section] of Object.entries(raw)) {
    if (!KEYS[name]) throw new Error(`${CONFIG}: ${JSON.stringify(name)} is not an agent; use ${Object.keys(KEYS).join(", ")}`);
    if (!object(section)) throw new Error(`${CONFIG}: ${name} must be an object`);
    for (const [key, value] of Object.entries(section)) {
      if (!(key in KEYS[name])) throw new Error(`${CONFIG}: ${name} has no setting ${JSON.stringify(key)}; use ${Object.keys(KEYS[name]).join(", ")}`);
      if (key === "mode") check(name, value, `${CONFIG}, ${name}.mode`);
      else if (!KEYS[name][key][0](value)) throw new Error(`${CONFIG}: ${name}.${key} must be ${KEYS[name][key][1]}`);
    }
  }
  return raw[agent] ?? {};
}

/** [program, ...arguments] that runs an agent's command with `args`. */
export function commandFor(agent, args = []) {
  const [program, ...leading] = settings(agent).command ?? [agent];
  return [program.replace(/^~(?=\/)/, os.homedir()), [...leading, ...args]];
}

/** The mode asked for, else the one in the settings, else null: follow the agent's own configuration. */
export function chooseMode(agent, { mode, sandbox }) {
  if (sandbox && sandbox !== "read" && sandbox !== "write") throw new Error(`sandbox must be "read" or "write", not ${JSON.stringify(sandbox)}`);
  if (mode && sandbox) throw new Error(`choose either a mode or ${sandbox === "read" ? "read-only" : `sandbox: "${sandbox}"`}, not both`);
  if (mode) return check(agent, mode, "mode");
  if (sandbox) return sandbox === "read" ? null : SANDBOXED[agent];
  return settings(agent).mode ?? null;
}

/** An agent's own setting, or its automatic mode when that setting would wait for a person. */
export const unattended = (agent, own) => (MODES[agent].includes(own) ? own : "auto");
