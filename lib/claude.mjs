// Claude Code sessions behind the same handle as Codex threads.
// Claude Code owns the conversation; turns.mjs hosts each turn and records what happened in it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { CONFIG, commandFor, settings, unattended } from "./config.mjs";
import { parseMaybe, updateIndex } from "./store.mjs";
import { HostedThread, readImage, readLines, startTurn } from "./turns.mjs";

// ---- Where sessions live -------------------------------------------------------------------

/** Claude Code keeps sessions per configuration directory, and accounts can each have their own. */
export function configDirs() {
  const dirs = [process.env.CLAUDE_CONFIG_DIR, "~/.claude", ...(settings("claude").configDirs ?? [])].filter(Boolean)
    .map((d) => path.resolve(d.replace(/^~(?=$|\/)/, os.homedir())));
  return [...new Set(dirs.flatMap((d) => { try { return [fs.realpathSync(d)]; } catch { return []; } }))];
}

/** The transcript of a session and the configuration directory it belongs to, or null. */
export function findSession(id) {
  for (const configDir of configDirs()) {
    const projects = path.join(configDir, "projects");
    if (!fs.existsSync(projects)) continue;
    for (const project of fs.readdirSync(projects)) {
      const file = path.join(projects, project, `${id}.jsonl`);
      if (fs.existsSync(file)) return { file, configDir };
    }
  }
  return null;
}

function requireSession(id) {
  const session = findSession(id);
  if (!session) throw new Error(`no Claude Code session ${id} in ${configDirs().join(", ")}. Claude Code deletes old sessions by itself, after 30 days unless set otherwise; one that is gone cannot be asked or continued, even if a history search still has its text. If it belongs to a configuration directory not listed here, add that to claude.configDirs in ${CONFIG}`);
  return session;
}

function transcript(id) {
  const { file, configDir } = requireSession(id);
  const records = readLines(file).filter((r) => !r.isSidechain);
  const last = (type, key) => records.findLast((r) => r.type === type)?.[key];
  return {
    file, configDir, records,
    title: last("custom-title", "customTitle") ?? last("ai-title", "aiTitle") ?? null,
    cwd: records.find((r) => r.cwd)?.cwd ?? null,
    updatedAt: fs.statSync(file).mtime.toISOString(),
  };
}

export function sessionDir(id) {
  const { cwd } = transcript(id);
  if (!cwd || !fs.existsSync(cwd)) throw new Error(`the session's directory ${cwd ?? ""} no longer exists; pass the directory to work in`);
  return cwd;
}

// ---- Running claude ------------------------------------------------------------------------

/** Errors that mean the account, not the request, is the problem. */
const ACCOUNT_ERRORS = new Set(["authentication_failed", "billing_error", "rate_limit"]);

/** The account to continue a thread with: its own, or another only if the user has allowed that. */
function accountFor(entry, last, switching) {
  const failed = last?.events.findLast((e) => ACCOUNT_ERRORS.has(e.error))?.error;
  const usable = isSignedIn(entry.configDir) && !failed;
  const other = usable ? null : configDirs().find((dir) => dir !== entry.configDir && isSignedIn(dir));
  if (switching && other) return other;
  if (!isSignedIn(entry.configDir)) throw new Error(`the Claude Code account this thread runs on, in ${entry.configDir}, is signed out; sign in to it again${other ? `, or set claude.allowAccountSwitch to true in ${CONFIG} to let another account continue the thread and receive its whole conversation` : ""}`);
  return entry.configDir;
}

/** The settings of an account. A project's own do not count: a repository must not widen access. */
function userSettings(configDir) {
  try { return JSON.parse(fs.readFileSync(path.join(configDir, "settings.json"), "utf8")) ?? {}; }
  catch { return {}; }
}

/**
 * The environment to run claude in. It includes the variables from the account's settings, because a
 * read-only run ignores those settings. Without a proxy named there, Claude Code would contact its
 * server directly, fail to renew the login and then drop it, which signs the user out everywhere.
 */
export function environment(configDir) {
  const own = Object.entries(userSettings(configDir).env ?? {}).map(([key, value]) => [key, String(value)]);
  const env = { ...process.env, ...Object.fromEntries(own), CLAUDE_CONFIG_DIR: configDir };
  // The caller may itself be a Claude Code session; its identity must not leak into the child.
  for (const key of Object.keys(env)) {
    if (key === "CLAUDECODE" || key === "CLAUDE_PID" || key === "CLAUDE_EFFORT" || /^CLAUDE_(REMOTE_CONTROL|CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT|SSE_PORT|STARTER))/.test(key)) delete env[key];
  }
  // Setting the default directory explicitly makes Claude Code look for a different stored login.
  if (configDir === path.join(os.homedir(), ".claude")) delete env.CLAUDE_CONFIG_DIR;
  return env;
}

const signedIn = new Map();
export function isSignedIn(dir) {
  if (!signedIn.has(dir)) {
    const r = spawnSync(...commandFor("claude", ["auth", "status"]), { env: environment(dir), encoding: "utf8", timeout: 20000 });
    if (r.error?.code === "ENOENT") throw new Error("the claude command was not found; install Claude Code first");
    signedIn.set(dir, r.status === 0);
  }
  return signedIn.get(dir);
}

/** The preferred configuration directory if it is signed in, else the first one that is. */
function accountDir(preferred) {
  const dirs = [...new Set([preferred, ...configDirs()].filter(Boolean))];
  for (const dir of dirs) if (isSignedIn(dir)) return dir;
  throw new Error(`Claude Code is not signed in for ${dirs.join(", ") || "any configuration directory"}; run claude auth login`);
}

/** Settings a read-only run still needs: how to sign in and which model to use. */
const CARRIED = ["apiKeyHelper", "awsAuthRefresh", "awsCredentialExport", "gcpAuthRefresh", "model", "effortLevel", "modelSettings"];
function carried(configDir) {
  const own = userSettings(configDir);
  return Object.fromEntries(CARRIED.filter((key) => key in own).map((key) => [key, own[key]]));
}

/**
 * What a thread may do. Read-only and acceptEdits threads run in Claude Code's sandbox, because
 * without it an unattended acceptEdits thread could not run commands at all. The other modes are
 * passed on as they are.
 */
function limits({ sandbox, mode = "acceptEdits", network = false, addDirs = [], cwd, configDir }, { quiet = false } = {}) {
  const read = sandbox === "read";
  const dirs = addDirs.flatMap((d) => ["--add-dir", path.resolve(d)]);
  const web = network ? ["WebFetch", "WebSearch"] : [];
  if (!read && mode !== "acceptEdits") return ["--permission-prompts", "none", "--permission-mode", mode, ...(web.length ? ["--allowedTools", ...web] : []), ...dirs];
  const options = {
    ...(read && carried(configDir)),
    ...(quiet && { disableAllHooks: true }),
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      ...(read && { filesystem: { denyWrite: [...new Set([cwd, fs.realpathSync(cwd), os.homedir()])] } }),
      ...(network ? { network: { allowedDomains: ["*"] } } : { network: { allowedDomains: [], strictAllowlist: true } }),
    },
  };
  return [
    "--permission-prompts", "none",
    "--permission-mode", read ? "dontAsk" : "acceptEdits",
    "--settings", JSON.stringify(options),
    // Editing tools and MCP servers run outside the sandbox, so a read-only run gets neither, and
    // --restricted keeps personal settings from exempting commands from the sandbox.
    ...(read ? ["--restricted", "--strict-mcp-config", "--tools", ["Bash", "Read", "Grep", "Glob", ...web].join(",")] : []),
    // The sandbox is what limits commands; without this, compound ones are refused outright.
    "--allowedTools", "Bash", ...web,
    ...dirs,
  ];
}

const STREAM = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--replay-user-messages"];
const choices = ({ model, effort, schema }) => [
  ...(model ? ["--model", model] : []),
  ...(effort ? ["--effort", effort] : []),
  ...(schema ? ["--json-schema", JSON.stringify(schema)] : []),
];

const content = (text, images = []) => [
  ...images.map((file) => { const { type, data } = readImage(file); return { type: "image", source: { type: "base64", media_type: type, data } }; }),
  { type: "text", text },
];

const runTurn = (entry, { args, text, images }) => startTurn(entry, { args, content: content(text, images) }, { env: environment(entry.configDir), label: "Claude Code" });

/** Start the session for an index entry; `from` carries over another session's conversation. */
export async function startSession(entry, opts, save) {
  const source = entry.from ? requireSession(entry.from) : null;
  const configDir = accountDir(source?.configDir);
  Object.assign(entry, { id: randomUUID(), configDir, ...(opts.sandbox === "read" ? { sandbox: "read" } : { mode: opts.mode ?? unattended("claude", userSettings(configDir).permissions?.defaultMode) }), ...(opts.network && { network: true }), ...(opts.addDirs?.length && { addDirs: opts.addDirs.map((d) => path.resolve(d)) }), ...(opts.model && { model: opts.model }), ...(opts.effort && { effort: opts.effort }) });
  save();
  const events = await runTurn(entry, {
    args: [...STREAM, "--session-id", entry.id, "--name", `feat. ${entry.name}`, ...(source ? ["--resume", source.file, "--fork-session"] : []), ...limits(entry), ...choices(opts)],
    text: opts.prompt,
    images: opts.images,
  });
  // Claude Code falls back to another mode when an account or its administrator does not allow one.
  const actual = events.find((e) => e.subtype === "init")?.permissionMode;
  if (entry.mode && actual && actual !== entry.mode) {
    entry.note = `Claude Code is running in ${actual} mode; ${entry.mode} is not available here`;
    entry.mode = actual;
  }
}

// ---- Reading events ------------------------------------------------------------------------

const EDITS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const textOf = (c) => (typeof c === "string" ? c : (Array.isArray(c) ? c : []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));

/** Steps in the shape Codex threads use. */
function steps(events) {
  const out = [];
  const calls = new Map();
  for (const e of events) {
    if (e.parent_tool_use_id || e.isMeta || !e.message) continue;
    const blocks = Array.isArray(e.message.content) ? e.message.content : [{ type: "text", text: e.message.content }];
    if (e.type === "assistant") {
      for (const b of blocks) {
        if (b.type === "text" && b.text?.trim()) out.push({ kind: "message", text: b.text });
        if (b.type !== "tool_use") continue;
        const step = b.name === "Bash" ? { kind: "command", command: b.input?.command ?? "", exitCode: null, status: "inProgress" }
          : EDITS.has(b.name) ? { kind: "files", paths: [b.input?.file_path ?? b.input?.notebook_path], status: "inProgress" }
            : { kind: "tool", tool: b.name, status: "inProgress" };
        calls.set(b.id, step);
        out.push(step);
      }
    }
    if (e.type !== "user") continue;
    for (const b of blocks) {
      const step = b.type === "tool_result" && calls.get(b.tool_use_id);
      if (!step) continue;
      step.status = b.is_error ? "failed" : "completed";
      if (step.kind === "command") step.exitCode = b.is_error ? Number(/^(?:Error: )?Exit code (\d+)/.exec(textOf(b.content))?.[1] ?? NaN) || null : 0;
    }
    const typed = blocks.some((b) => b.type === "tool_result") ? "" : textOf(e.message.content).trim();
    if (typed && !/^<(command-|local-command|system-reminder|task-notification|bash-)/.test(typed)) out.push({ kind: "input", text: typed });
  }
  return out;
}

function summarize(turn) {
  const list = steps(turn.events);
  const exit = turn.events.find((e) => e.type === "feat" && "exit" in e);
  const result = turn.events.findLast((e) => e.type === "result");
  const text = result?.result || list.findLast((s) => s.kind === "message")?.text || null;
  const stopped = exit?.stopped || result?.terminal_reason?.startsWith("aborted");
  const state = turn.running ? "running" : stopped ? "interrupted" : result?.subtype === "success" && !result.is_error ? "completed" : "failed";
  return {
    turnId: String(turn.n),
    state,
    text,
    structured: result?.structured_output,
    error: state === "failed" ? result?.errors?.join("; ") || result?.result || exit?.stderr || "Claude Code ended without a result" : null,
    filesChanged: [...new Set(list.filter((s) => s.kind === "files" && s.status === "completed").flatMap((s) => s.paths).filter(Boolean))],
    commands: list.filter((s) => s.kind === "command").map(({ command, exitCode, status }) => ({ command, exitCode, status })),
    images: [],
    durationMs: result?.duration_ms ?? null,
  };
}

/** What Claude Code itself says about a session feat did not start. */
function liveState(id, configDir) {
  const r = spawnSync(...commandFor("claude", ["agents", "--json", "--all"]), { env: environment(configDir), encoding: "utf8", timeout: 20000 });
  let found;
  try { found = JSON.parse(r.stdout).find((s) => s.sessionId === id); } catch { return "unknown"; }
  if (!found) return "not running";
  if (found.status === "busy" || found.state === "working") return "running";
  return found.state === "blocked" || found.status === "waiting" ? "waiting for its user" : "open, idle";
}

export class ClaudeThread extends HostedThread {
  label = "Claude Code";
  steps = steps;
  summarize = summarize;

  async history() {
    const t = transcript(this.id);
    return { title: t.title, cwd: t.cwd, list: steps(t.records), state: liveState(this.id, t.configDir) };
  }

  begin(text, { schema, effort, model, images } = {}, last) {
    const { file } = requireSession(this.id);
    const switching = settings("claude").allowAccountSwitch === true;
    const configDir = accountFor(this.entry, last, switching);
    if (configDir !== this.entry.configDir) {
      this.entry.configDir = configDir;
      updateIndex((entries) => entries.map((e) => (e.id === this.id ? { ...e, configDir } : e)));
      this.note = `continuing with the account in ${configDir}, which now receives the whole conversation`;
    }
    return runTurn(this.entry, {
      // Another account finds the session only by its file, and Claude Code wants the switch spelled out.
      args: [...STREAM, "--resume", ...(switching ? [file, "--allow-account-switch"] : [this.id]), ...limits(this.entry), ...choices({ schema, effort: effort ?? this.entry.effort, model: model ?? this.entry.model })],
      text, images,
    });
  }
}

// ---- Asking and models ---------------------------------------------------------------------

/** One question to a copy of a session that is neither saved nor able to change anything. */
export async function askSession(id, prompt, { model, effort, schema, images, timeoutMs }) {
  const source = transcript(id);
  const configDir = accountDir(source.configDir);
  const cwd = source.cwd && fs.existsSync(source.cwd) ? source.cwd : process.cwd();
  const args = [...STREAM, "--resume", source.file, "--fork-session", "--no-session-persistence", ...limits({ sandbox: "read", cwd, configDir }, { quiet: true }), ...choices({ model, effort, schema })];
  const message = { type: "user", message: { role: "user", content: content(prompt, images) }, parent_tool_use_id: null };
  const { events, code, stderr, timedOut } = await converse(args, { cwd, configDir, send: message, until: (e) => e.type === "result", timeoutMs });
  if (timedOut) throw new Error(`no answer within ${Math.round(timeoutMs / 1000)}s; the original session is unaffected`);
  if (!events.some((e) => e.type === "result")) throw new Error(`${stderr || `claude exited with code ${code}`}; the original session is unaffected`);
  const { state, text, structured, error, commands, durationMs } = summarize({ n: 1, events, running: false });
  return {
    from: { agent: "claude", id, title: source.title, cwd: source.cwd, updatedAt: source.updatedAt },
    state, text, parsed: structured ?? parseMaybe(text), error, commands, durationMs,
  };
}

/** Send one message to a foreground claude and collect events until the awaited one arrives. */
function converse(args, { cwd, configDir, send, until, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(...commandFor("claude", args), { cwd, env: environment(configDir), stdio: ["pipe", "pipe", "pipe"] });
    const events = [];
    let stderr = "", timedOut = false, linger;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeoutMs);
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      try { events.push(JSON.parse(line)); } catch { return; }
      if (!until(events.at(-1))) return;
      clearTimeout(timer);
      child.stdin.end();
      linger = setTimeout(() => child.kill("SIGTERM"), 5000);
    });
    child.on("error", (err) => { clearTimeout(timer); reject(err.code === "ENOENT" ? new Error("the claude command was not found; install Claude Code first") : err); });
    child.on("close", (code) => { clearTimeout(timer); clearTimeout(linger); resolve({ events, code, stderr: stderr.trim(), timedOut }); });
    child.stdin.write(JSON.stringify(send) + "\n");
  });
}

/** Models offered to the signed-in account, in the shape of Codex's catalog. */
export async function listClaudeModels() {
  const configDir = accountDir();
  const isReply = (e) => e.type === "control_response" && e.response?.request_id === "models";
  const { events, stderr } = await converse([...STREAM, "--no-session-persistence"], { cwd: process.cwd(), configDir, send: { type: "control_request", request_id: "models", request: { subtype: "initialize" } }, until: isReply, timeoutMs: 30000 });
  const models = events.find(isReply)?.response?.response?.models;
  if (!Array.isArray(models)) throw new Error(`Claude Code did not return its models${stderr ? `: ${stderr}` : ""}`);
  return models.map((m) => ({
    id: m.value, displayName: m.displayName, description: m.description, isDefault: m.value === "default",
    supportedReasoningEfforts: (m.supportedEffortLevels ?? []).map((reasoningEffort) => ({ reasoningEffort })),
  }));
}

export function claudeVersion() {
  try { return execFileSync(...commandFor("claude", ["--version"]), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(); }
  catch (err) { return `unavailable: ${err.message.split("\n")[0]}`; }
}
