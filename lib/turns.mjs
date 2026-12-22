// Turns that feat hosts itself, for agents without a daemon that takes messages from a shell.
// Each turn runs in its own detached runner (<agent>-runner.mjs), which outlives the command that
// started it and exits with the turn. In ~/.feat/<agent>/<run>/:
//   <n>.json       what to run
//   <n>.jsonl      the agent's events, plus { type: "feat" } records from the runner
//   <n>.in.jsonl   requests to the runner: { id, op: "steer" | "stop", text }

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { HOME, brief, git, gitStatus, parseMaybe, untracked } from "./store.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function readLines(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (err) { if (err.code === "ENOENT") return []; throw err; }
  return text.split("\n").flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
}

const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export function readImage(file) {
  const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!type) throw new Error(`cannot attach ${file}; use png, jpg, gif or webp`);
  return { type, data: fs.readFileSync(file).toString("base64") };
}

const runId = (entry) => entry.run ?? entry.id;
const runDir = (entry) => path.join(HOME, entry.agent, runId(entry));
function turnNumbers(entry) {
  try { return fs.readdirSync(runDir(entry)).map((f) => Number(/^(\d+)\.json$/.exec(f)?.[1])).filter(Boolean).sort((a, b) => a - b); }
  catch { return []; }
}

function runnerAlive(entry, pid) {
  if (!pid) return false;
  // A reused pid must not pass for the runner, so check what the process is.
  const r = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 && r.stdout.includes(runId(entry));
}

export function readTurn(entry, n = turnNumbers(entry).at(-1)) {
  if (!n) return null;
  const file = path.join(runDir(entry), String(n));
  let events = readLines(`${file}.jsonl`);
  let running = !events.some((e) => e.type === "feat" && "exit" in e);
  const pid = events.find((e) => e.type === "feat" && e.pid)?.pid;
  const starting = !pid && Date.now() - fs.statSync(`${file}.json`).mtimeMs < 10000;
  if (running && !starting && !runnerAlive(entry, pid)) { events = readLines(`${file}.jsonl`); running = false; }
  return { n, file, events, running };
}

/** Run a turn in a detached runner. Returns once the agent has started on it. */
export async function startTurn(entry, spec, { env = process.env, label }) {
  const dir = runDir(entry);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const n = (turnNumbers(entry).at(-1) ?? 0) + 1;
  const file = path.join(dir, String(n));
  fs.writeFileSync(`${file}.json`, JSON.stringify({ ...spec, cwd: entry.cwd }), { mode: 0o600 });
  const runner = spawn(process.execPath, [fileURLToPath(new URL(`./${entry.agent}-runner.mjs`, import.meta.url)), dir, String(n)], { cwd: entry.cwd, env, detached: true, stdio: "ignore" });
  runner.unref();
  for (const deadline = Date.now() + 60000; ; await sleep(100)) {
    const events = readLines(`${file}.jsonl`);
    if (events.some((e) => e.type !== "feat")) return events;
    const exit = events.find((e) => "exit" in e);
    if (exit) throw new Error(exit.stderr || `${label} exited with code ${exit.exit} before starting`);
    if (Date.now() > deadline) { try { process.kill(runner.pid); } catch {} throw new Error(`${label} did not start within 60s`); }
  }
}

export function discardTurns(entry) {
  if (readTurn(entry)?.running) throw new Error(`${entry.name} is still running; stop it first`);
  fs.rmSync(runDir(entry), { recursive: true, force: true });
}

/**
 * The handle on such a thread, matching the Codex one. A subclass provides `label`, `steps(events)`,
 * `summarize(turn)`, `begin(text, opts, lastTurn)` to start a turn, and for a session feat did not start,
 * `history()`: { title, cwd, list, state }.
 */
export class HostedThread {
  constructor(entry) {
    this.entry = entry;
    this.name = entry.name;
    this.id = entry.id;
    this.cwd = entry.cwd;
  }

  #requireOwn(action) {
    if (this.entry.foreign) throw new Error(`feat did not start ${this.id}, so it cannot ${action} it; use feat ask for a question, or feat start <name> --from ${this.entry.agent}:${this.id} to continue from it`);
  }

  #turn() {
    return this.id.startsWith("pending:") ? null : readTurn(this.entry);
  }

  #startedTurn() {
    const turn = this.#turn();
    if (!turn) throw new Error(`task ${this.name} never started a ${this.label} session; inspect feat show`);
    return turn;
  }

  async #foreign() {
    const h = await this.history();
    this.cwd = this.entry.cwd = h.cwd;
    this.entry.title = h.title;
    return { ...brief(this.entry), state: h.state, turns: h.list.filter((s) => s.kind === "input").length, lastMessage: h.list.findLast((s) => s.kind === "message")?.text ?? null, filesChanged: [], steps: h.list };
  }

  async status() {
    if (this.entry.foreign) { const { steps, ...s } = await this.#foreign(); return s; }
    const turn = this.#turn();
    if (!turn) return { ...brief(this.entry), state: this.entry.startup ?? "none", turns: 0, lastMessage: this.entry.startupError ?? null };
    const r = this.summarize(turn);
    return {
      ...brief(this.entry), state: r.state,
      ...(this.entry.startup && { startup: this.entry.startup, startupError: this.entry.startupError }),
      turns: turn.n, lastMessage: r.text ?? r.error, filesChanged: r.filesChanged,
    };
  }

  async peek(n = 15) {
    if (this.entry.foreign) { const s = await this.#foreign(); return { ...s, steps: s.steps.slice(-n) }; }
    return { ...(await this.status()), steps: this.steps(this.#turn()?.events ?? []).slice(-n) };
  }

  async result() {
    if (this.entry.foreign) {
      const { state, lastMessage } = await this.status();
      if (state === "running") return null;
      return { ...brief(this.entry), state, text: lastMessage, parsed: parseMaybe(lastMessage), error: null, filesChanged: [], commands: [], images: [], durationMs: null, gitStatus: this.cwd && fs.existsSync(this.cwd) ? gitStatus(this.cwd) : null };
    }
    const turn = this.#startedTurn();
    if (turn.running) return null;
    const { structured, ...r } = this.summarize(turn);
    return { ...brief(this.entry), ...r, parsed: structured ?? parseMaybe(r.text), gitStatus: gitStatus(this.cwd) };
  }

  async wait({ timeoutMs = 0, pollMs = 1000 } = {}) {
    this.#requireOwn("wait for");
    const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
    for (;;) {
      const r = await this.result();
      if (r) return r;
      if (Date.now() >= deadline) return null;
      await sleep(Math.min(pollMs, deadline - Date.now()));
    }
  }

  async #request(op, text) {
    const turn = this.#turn();
    if (!turn?.running) return false;
    const id = randomUUID();
    fs.appendFileSync(`${turn.file}.in.jsonl`, JSON.stringify({ id, op, text }) + "\n", { mode: 0o600 });
    for (const deadline = Date.now() + 10000; Date.now() < deadline; await sleep(100)) {
      const now = readTurn(this.entry, turn.n);
      const ack = now.events.find((e) => e.ack === id);
      if (ack) return ack.ok;
      if (!now.running) return false;
    }
    throw new Error(`${this.name} did not acknowledge the request within 10s; inspect feat show before retrying`);
  }

  async steer(text) {
    this.#requireOwn("steer");
    if (!text?.trim()) throw new Error("guidance text is required");
    if (!(await this.#request("steer", text))) throw new Error(`${this.name} is not running; use send to start a new turn`);
  }

  async interrupt() {
    this.#requireOwn("stop");
    if (!(await this.#request("stop"))) return false;
    // The agent acknowledges at once but takes a moment to exit; a follow-up should find it stopped.
    await this.wait({ timeoutMs: 15000, pollMs: 100 });
    return true;
  }

  async send(text, opts = {}) {
    this.#requireOwn("add turns to");
    if (!text?.trim()) throw new Error("a message is required");
    const last = this.#startedTurn();
    if (last.running) throw new Error(`${this.name} is still running; steer it or wait`);
    await this.begin(text, opts, last);
    return this;
  }

  diff({ stat = false } = {}) {
    this.#requireOwn("diff");
    return git(this.cwd, "diff", ...(stat ? ["--stat"] : []), this.entry.baseCommit ?? "HEAD", "--") + (stat ? "" : untracked(this.cwd));
  }
}
