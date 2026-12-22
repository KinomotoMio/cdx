// Antigravity (the agy command) behind the same handle as Codex threads, spoken to over ACP.
// Antigravity owns the conversation; turns.mjs hosts each turn and records what happened in it.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connectAcp } from "./acp.mjs";
import { commandFor, unattended } from "./config.mjs";
import { parseMaybe } from "./store.mjs";
import { HostedThread, readImage, startTurn } from "./turns.mjs";

const ROOT = path.join(os.homedir(), ".gemini", "antigravity-cli");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const hasAgySession = (id) => UUID.test(id) && fs.existsSync(path.join(ROOT, "conversations", `${id}.db`));

// ---- Limits --------------------------------------------------------------------------------

/**
 * Commands start in agy's sandbox, which has no network. In default mode it lets them write nothing
 * in the working directory, so that mode carries read-only threads. In auto mode agy reviews
 * commands that need to leave the sandbox and runs the ones it finds safe, without telling feat.
 */
const modeFor = ({ sandbox, mode = "auto" }) => (sandbox === "read" ? "default" : mode);
function ownMode() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, "settings.json"), "utf8")).agentMode; } catch { return undefined; }
}
const argsFor = ({ addDirs = [] }) => ["acp", "--sandbox", ...addDirs.flatMap((d) => ["--add-dir", d])];

/**
 * Nobody is there to approve anything, so allow what the sandbox already limits and refuse the rest.
 * Auto mode has approved the harmless commands by itself; what it still asks about is refused.
 */
export const decider = (mode, onRefuse = () => {}) => ({ toolCall = {}, options = [] }) => {
  const input = { ...toolCall.args, ...toolCall.rawInput };
  const leavesSandbox = Object.entries(input).some(([key, value]) => /sandbox/i.test(key) && value);
  const allowed = !leavesSandbox && (["read", "search"].includes(toolCall.kind) || (["default", "accept-edits"].includes(mode) && toolCall.kind === "execute"));
  const option = allowed && options.find((o) => o.kind === "allow_once");
  if (option) return option;
  onRefuse(toolCall.title ?? toolCall.name ?? "an action");
  return null;
};

// ---- Sessions ------------------------------------------------------------------------------

/** Open a session with `session/new`, `/resume` or `/fork`, then apply the model, effort and mode. */
export async function openSession(client, { method, params, model, effort, mode }) {
  let opened;
  try { opened = await client.request(method, { mcpServers: [], ...params }); }
  catch (err) { throw /auth|sign.?in|log.?in/i.test(err.message) ? new Error(`Antigravity is not signed in; run agy login (${err.message})`) : err; }
  const sessionId = opened.sessionId ?? params.sessionId;
  const set = (configId, value) => client.request("session/set_config_option", { sessionId, configId, value });
  if (model) {
    // agy models prints ids such as gemini-x-high: a model family followed by its effort.
    const families = (opened.configOptions?.find((o) => o.id === "model")?.options ?? []).map((o) => o.value);
    const family = families.filter((f) => model === f || model.startsWith(`${f}-`)).sort((a, b) => b.length - a.length)[0];
    if (!family) throw new Error(`Antigravity has no model ${model}; see feat models --agent agy`);
    await set("model", family);
    effort ??= model.slice(family.length + 1) || undefined;
  }
  if (effort) await set("thought_level", effort);
  await client.request("session/set_mode", { sessionId, modeId: mode });
  return sessionId;
}

async function findSession(client, id) {
  for (let cursor; ;) {
    const page = await client.request("session/list", { cwd: null, ...(cursor && { cursor }) });
    const found = page.sessions?.find((s) => s.sessionId === id);
    if (found) return found;
    if (!page.nextCursor || page.nextCursor === cursor) throw new Error(`no Antigravity session ${id}; feat reaches the ones agy conversations list shows, not those of the desktop app`);
    cursor = page.nextCursor;
  }
}

const connect = (options) => connectAcp(...commandFor("agy", argsFor(options)), options);
const usableDir = (dir) => (dir && fs.existsSync(dir) ? dir : process.cwd());

export async function sessionDir(id) {
  const client = await connect({ cwd: process.cwd() });
  try {
    const { cwd } = await findSession(client, id);
    if (!cwd || !fs.existsSync(cwd)) throw new Error(`the session's directory ${cwd ?? ""} no longer exists; pass the directory to work in`);
    return cwd;
  } finally { client.kill(); }
}

// ---- Turns ---------------------------------------------------------------------------------

function prompt(text, images = [], schema) {
  return [
    ...images.map((file) => { const { type, data } = readImage(file); return { type: "image", mimeType: type, data }; }),
    // ACP has no output schema, so this is a request, not a guarantee.
    { type: "text", text: schema ? `${text}\n\nReply with only a JSON value that matches this JSON Schema, without a code fence:\n${JSON.stringify(schema)}` : text },
  ];
}

const begin = (entry, open, { text, images, schema, model, effort }) => startTurn(entry, {
  args: argsFor(entry),
  open: { ...open, params: { ...open.params, cwd: entry.cwd }, mode: modeFor(entry), model, effort },
  content: prompt(text, images, schema),
}, { label: "Antigravity" });

export async function startSession(entry, opts, save) {
  Object.assign(entry, { run: randomUUID(), ...(opts.sandbox === "read" ? { sandbox: "read" } : { mode: opts.mode ?? unattended("agy", ownMode()) }), ...(opts.addDirs?.length && { addDirs: opts.addDirs.map((d) => path.resolve(d)) }), ...(opts.model && { model: opts.model }), ...(opts.effort && { effort: opts.effort }) });
  save();
  if (opts.network && entry.mode !== "auto") throw new Error(`agy gives commands network access only in auto mode, where it reviews the ones that need it; drop --net or use --mode auto instead of ${entry.mode ?? "read-only"}`);
  const open = entry.from ? { method: "session/fork", params: { sessionId: entry.from } } : { method: "session/new", params: {} };
  const events = await begin(entry, open, { ...opts, text: opts.prompt });
  entry.id = events.find((e) => e.type === "session").id;
  save();
}

// ---- Reading events ------------------------------------------------------------------------

/** Steps in the shape Codex threads use. */
function steps(events) {
  const out = [];
  const calls = new Map();
  let open = null; // the message that further chunks belong to
  const chunk = (kind, text) => {
    if (open?.kind === kind) open.text += text;
    else out.push(open = { kind, text });
  };
  for (const e of events) {
    if (e.type === "input") { open = null; out.push({ kind: "input", text: e.text }); continue; }
    const u = e.type === "update" ? e.update : null;
    if (u?.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") chunk("message", u.content.text);
    else if (u?.sessionUpdate === "user_message_chunk" && u.content?.type === "text") chunk("input", u.content.text);
    else if (/^tool_call/.test(u?.sessionUpdate ?? "")) {
      open = null;
      let step = calls.get(u.toolCallId);
      if (!step) {
        step = u.kind === "execute" ? { kind: "command", command: u.rawInput?.CommandLine ?? u.title ?? "", exitCode: null }
          : u.kind === "edit" ? { kind: "files", paths: [] } : { kind: "tool", tool: u.name ?? u.title };
        calls.set(u.toolCallId, step);
        out.push(step);
      }
      if (step.kind === "files" && u.locations?.length) step.paths = u.locations.map((l) => l.path);
      if (step.kind === "command") step.exitCode = u.rawOutput?.exit_code ?? step.exitCode;
      step.status = u.status === "failed" || step.exitCode ? "failed" : u.status === "completed" ? "completed" : "inProgress";
    }
  }
  return out;
}

/** Pictures land in the conversation's folder; no event lists them. */
function picturesFrom(id, since, until) {
  const dir = path.join(ROOT, "brain", id);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter((n) => /\.(png|jpe?g|webp)$/i.test(n)).map((n) => ({ path: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }))
    .filter((p) => p.at >= since && p.at <= until).sort((a, b) => a.at - b.at).map((p) => ({ path: p.path, status: "completed" }));
}

const unfenced = (text) => parseMaybe(/^\s*```(?:json)?\s*\n([\s\S]*?)\n```\s*$/.exec(text ?? "")?.[1] ?? text) ?? undefined;

function summarize(turn, id) {
  const list = steps(turn.events);
  const own = turn.events.filter((e) => e.type === "feat");
  const began = own.find((e) => e.pid)?.at;
  const exit = own.find((e) => "exit" in e);
  const result = turn.events.findLast((e) => e.type === "result");
  const refused = turn.events.filter((e) => e.type === "refused").map((e) => e.title);
  const text = list.findLast((s) => s.kind === "message")?.text.trim() || null;
  // agy ends the turn quietly after a refusal, which must not pass for finished work.
  const cutShort = refused.length > 0 && list.at(-1)?.kind !== "message";
  const state = turn.running ? "running" : exit?.stopped || result?.stopReason === "cancelled" ? "interrupted"
    : result?.stopReason === "end_turn" && !cutShort ? "completed" : "failed";
  return {
    turnId: String(turn.n),
    state,
    text,
    structured: unfenced(text),
    error: state !== "failed" ? null : result?.error
      ?? (cutShort ? `Antigravity stopped because this needed approval, which nobody can give in an unattended thread: ${refused.join("; ")}` : null)
      ?? (result?.stopReason ? `Antigravity stopped: ${result.stopReason}` : exit?.stderr || "Antigravity ended without a result"),
    filesChanged: [...new Set(list.filter((s) => s.kind === "files" && s.status === "completed").flatMap((s) => s.paths))],
    commands: list.filter((s) => s.kind === "command").map(({ command, exitCode, status }) => ({ command, exitCode, status })),
    images: began && id ? picturesFrom(id, began, exit?.at ?? Date.now()) : [],
    durationMs: exit?.at && began ? exit.at - began : null,
  };
}

export class AgyThread extends HostedThread {
  label = "Antigravity";
  steps = steps;
  summarize = (turn) => summarize(turn, this.id);

  async history() {
    const events = [];
    const client = await connect({ cwd: process.cwd(), onUpdate: (update) => events.push({ type: "update", update }) });
    try {
      const { title, cwd } = await findSession(client, this.id);
      await client.request("session/load", { sessionId: this.id, cwd: usableDir(cwd), mcpServers: [] });
      return { title, cwd, list: steps(events), state: "not reported by Antigravity" };
    } finally { client.kill(); }
  }

  begin(text, { schema, effort, model, images } = {}) {
    return begin(this.entry, { method: "session/resume", params: { sessionId: this.id } }, { text, images, schema, model: model ?? this.entry.model, effort: effort ?? (model ? undefined : this.entry.effort) });
  }
}

// ---- Asking and models ---------------------------------------------------------------------

/** One question to a read-only fork, which is deleted once it has answered. */
export async function askSession(id, question, { model, effort, schema, images, timeoutMs }) {
  const events = [];
  const client = await connect({
    cwd: process.cwd(),
    onUpdate: (update) => events.push({ type: "update", update }),
    decide: decider(modeFor({ sandbox: "read" }), (title) => events.push({ type: "refused", title })),
  });
  let fork;
  try {
    const source = await findSession(client, id);
    fork = await openSession(client, { method: "session/fork", params: { sessionId: id, cwd: usableDir(source.cwd) }, model, effort, mode: modeFor({ sandbox: "read" }) });
    const began = Date.now();
    events.length = 0;
    const { stopReason } = await client.request("session/prompt", { sessionId: fork, prompt: prompt(question, images, schema) }, timeoutMs)
      .catch((err) => { throw /no reply within/.test(err.message) ? new Error(`no answer within ${Math.round(timeoutMs / 1000)}s; the original session is unaffected`) : err; });
    const { state, text, structured, error, commands } = summarize({ n: 1, running: false, events: [...events, { type: "result", stopReason }] });
    return {
      from: { agent: "agy", id, title: source.title, cwd: source.cwd, updatedAt: source.updatedAt },
      state, text, parsed: structured ?? null, error, commands, durationMs: Date.now() - began,
    };
  } finally {
    await client.close();
    if (fork && fork !== id) discardFork(fork);
  }
}

function discardFork(id) {
  if (!UUID.test(id)) return;
  try {
    execFileSync(...commandFor("agy", ["conversations", "clean", "--yes", id]), { stdio: "ignore", timeout: 20000 });
    fs.rmSync(path.join(ROOT, "brain", id), { recursive: true, force: true }); // clean leaves its logs behind
  } catch (err) { process.stderr.write(`feat: could not delete the temporary copy ${id}: ${err.message.split("\n")[0]}\n`); }
}

const run = (args) => {
  try { return execFileSync(...commandFor("agy", args), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 }).trim(); }
  catch (err) { throw new Error(err.code === "ENOENT" ? "the agy command was not found; install the Antigravity CLI first" : `agy ${args[0]}: ${(err.stderr || err.message).trim().split("\n")[0]}`); }
};
const table = (text) => text.split("\n").map((l) => l.split("\t")).filter((c) => c.length > 1);

export function listAgyModels() {
  const models = table(run(["models"])).map(([id, displayName]) => ({ id, displayName }));
  if (!models.length) throw new Error("agy models listed nothing; check agy login");
  return models;
}

export function agyVersion() {
  try { return run(["--version"]); } catch (err) { return `unavailable: ${err.message}`; }
}
