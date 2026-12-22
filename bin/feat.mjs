#!/usr/bin/env node
// feat: delegate work to Codex, Claude Code and Antigravity, and reach the sessions they already have.

import fs from "node:fs";
import path from "node:path";
import { closeConnection } from "../lib/connection.mjs";
import * as codex from "../lib/threads.mjs";
import { listModels } from "../lib/models.mjs";
import { listAgyModels } from "../lib/agy.mjs";
import { listClaudeModels } from "../lib/claude.mjs";
import { quota } from "../lib/quota.mjs";
import { report } from "../lib/report.mjs";

const HELP = `feat — delegate work to Codex, Claude Code and Antigravity threads that keep running after feat exits

  feat start <name> [prompt] [--agent codex|claude|agy] [-f brief.md] [-C dir] [--worktree] [--from session] [-m model] [-e effort]
                   [--mode mode | --read-only] [--net] [--add-dir dir]... [-i image]... [--schema file.json] [--wait]
  feat ls [--faded]                threads feat started, with their state
  feat models [--agent codex|claude|agy] [--all] [--provider id]   models currently available
  feat quota [--agent name]        how much of each agent's allowance is left; spends nothing
  feat show <name|session> [-n 15] state and latest steps; also works on sessions feat did not start
  feat wait <name> [--timeout 30m] block until the current turn ends; print its result
  feat result <name|session>       how the last turn ended
  feat steer <name> <text|-f file> add guidance to the running turn
  feat send <name> <text|-f file> [-i image]... [--schema file.json] [--wait]   a new turn on a stopped thread
  feat stop <name>                 interrupt the running turn
  feat ask <session> <question|-f file> [-m model] [-e effort] [--schema file.json] [--timeout 10m]
                                  ask any session without changing it
  feat diff <name> [--stat]        changes since the thread started
  feat fade <name|session>...      put sessions into their agent's own archive; they stay readable (Codex only)
  feat encore <name|session>...    bring archived sessions back; runs nothing
  feat forget <name>               drop it from feat's list (the agent keeps the session)
  feat run <script.mjs | - | -e code>   run a script with start/thread/ask/list/all/fade/encore/forget in scope
  feat report <text|-f file> [--thread name]   record a problem with feat itself in ~/.feat/reports/

  <session> is codex:<id>, claude:<id>, agy:<id>, a codex://threads/ link, an id as obelisk prints it, or a name.
  A lone - in place of the text reads it from standard input.
  Settings go in ~/.feat/config.json, one section per agent; README.md describes them.
  --mode takes the agent's own name for what it may do unasked:
      codex   read-only, workspace-write, approve-for-me, danger-full-access
      claude  plan, acceptEdits, auto, dontAsk, bypassPermissions
      agy     plan, accept-edits, auto
    Without it, ~/.feat/config.json decides, e.g. { "codex": { "mode": "workspace-write" } },
    then the agent's own configuration; one that would wait for approval becomes its automatic mode.
  --json prints machine-readable output for any command.`;

function parse(argv) {
  const flags = { addDir: [], image: [] };
  const rest = [];
  const value = { f: "file", C: "cwd", m: "model", e: "effort", n: "n", i: "image", "-schema": "schema", "-timeout": "timeout", "-add-dir": "addDir", "-thread": "thread", "-provider": "provider", "-from": "from", "-agent": "agent", "-mode": "mode" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest.push(...argv.slice(i + 1)); break; }
    if (a === "-e" && rest[0] === "run") { flags.code = argv[++i]; continue; }
    const key = a.startsWith("-") ? value[a.slice(1)] : undefined;
    if (key === "addDir" || key === "image") flags[key].push(argv[++i]);
    else if (key) flags[key] = argv[++i];
    else if (a === "--worktree") flags.worktree = true;
    else if (a === "--read-only") flags.readOnly = true;
    else if (a === "--net") flags.net = true;
    else if (a === "--wait") flags.wait = true;
    else if (a === "--json") flags.json = true;
    else if (a === "--stat") flags.stat = true;
    else if (a === "--all") flags.all = true;
    else if (a === "--faded" || a === "--archived") flags.faded = true;
    else if (a === "-h" || a === "--help") flags.help = true;
    else if (/^-\S+$/.test(a)) throw new Error(`unknown option ${a}; see feat help, or put -- before text that starts with a dash`);
    else rest.push(a);
  }
  return { flags, rest };
}

function duration(s) {
  if (!s) return 0;
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(s);
  if (!m) throw new Error(`bad duration ${s}`);
  return Number(m[1]) * { ms: 1, s: 1e3, m: 6e4, h: 36e5 }[m[2] ?? "s"];
}

function text(flags, words) {
  const stdin = flags.file === "-" || (!flags.file && words.length === 1 && words[0] === "-");
  if (flags.file && !stdin) return fs.readFileSync(flags.file, "utf8");
  if (words.length && !stdin) return words.join(" ");
  if (stdin || !process.stdin.isTTY) return fs.readFileSync(0, "utf8");
  return "";
}

function schema(flags) {
  return flags.schema ? JSON.parse(fs.readFileSync(flags.schema, "utf8")) : undefined;
}

const clip = (s, n = 400) => (s && s.length > n ? s.slice(0, n) + "…" : s ?? "");

function printStatus(s) {
  console.log(`${s.title ?? s.name}  ${s.agent}${s.mode ? ` ${s.mode}` : ""}  ${s.state}${s.archived ? ", faded" : ""}  turns=${s.turns}  ${s.cwd}${s.branch ? `  (${s.branch})` : ""}`);
  if (s.filesChanged?.length) console.log(`  files: ${s.filesChanged.join(", ")}`);
  if (s.lastMessage) console.log(`  last: ${clip(s.lastMessage, 300).replace(/\n/g, "\n        ")}`);
}

function printStep(st) {
  const line = {
    message: () => `> ${clip(st.text, 300)}`,
    plan: () => `plan: ${clip(st.text, 300)}`,
    command: () => `$ ${clip(st.command, 160)}${st.exitCode != null ? `  → ${st.exitCode}` : `  (${st.status})`}`,
    files: () => `~ ${st.paths.join(", ")}`,
    tool: () => `tool ${st.tool} (${st.status})`,
    image: () => `image ${st.path ?? `(${st.status})`}`,
    input: () => `< ${clip(st.text, 200)}`,
  }[st.kind]();
  console.log("  " + line.replace(/\n/g, "\n    "));
}

function printResult(r) {
  if (!r) return console.log("still running");
  console.log(`${r.name}  ${r.state}${r.durationMs ? `  ${Math.round(r.durationMs / 1000)}s` : ""}  ${r.cwd}`);
  if (r.error) console.log(`error: ${r.error}`);
  if (r.gitStatus?.length) console.log(`git: ${r.gitStatus.join(", ")}`);
  for (const img of r.images) console.log(`image: ${img.path ?? `not saved (${img.failure?.message ?? img.status})`}`);
  const failed = r.commands.filter((c) => c.exitCode && c.exitCode !== 0);
  if (failed.length) console.log(`failed commands: ${failed.map((c) => `${clip(c.command, 80)} → ${c.exitCode}`).join("; ")}`);
  if (r.text) console.log(`\n${r.text}`);
}

function printAnswer(r) {
  console.log(`from ${r.from.agent} ${r.from.id}  ${r.from.title ?? "(untitled)"}  (last active ${r.from.updatedAt.slice(0, 10)})`);
  if (r.state !== "completed") console.log(`${r.state}${r.error ? `: ${r.error}` : ""}`);
  if (r.text) console.log(`\n${r.text}`);
}

async function runScript(flags, file) {
  let code;
  if (flags.code != null) code = flags.code;
  else if (!file || file === "-") code = fs.readFileSync(0, "utf8");
  else code = fs.readFileSync(path.resolve(file), "utf8");
  const AsyncFunction = (async () => {}).constructor;
  const fn = new AsyncFunction("start", "thread", "ask", "list", "all", "fade", "encore", "forget", code);
  const out = await fn(codex.start, codex.thread, codex.ask, codex.list, codex.all, codex.fade, codex.encore, codex.forget);
  if (out !== undefined) console.log(JSON.stringify(out, null, 2));
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "-h" || cmd === "--help") return console.log(HELP);
  const { flags, rest } = parse([cmd, ...argv]);
  rest.shift();
  const [name, ...words] = rest;
  const out = (value, human) => (flags.json ? console.log(JSON.stringify(value, null, 2)) : human(value));

  switch (cmd) {
    case "models": {
      const catalogs = { codex: () => listModels({ includeHidden: flags.all, modelProvider: flags.provider }), claude: listClaudeModels, agy: listAgyModels };
      const catalog = catalogs[flags.agent ?? "codex"];
      if (!catalog) throw new Error(`agent must be one of ${Object.keys(catalogs).join(", ")}, not ${flags.agent}`);
      const models = await catalog();
      return out(models, (v) => {
        if (!v.length) return console.log("no models available");
        for (const model of v) {
          const marker = model.isDefault ? " *" : "";
          const efforts = model.supportedReasoningEfforts?.map((e) => e.reasoningEffort).join(", ") || "none advertised";
          console.log(`${model.id}${marker}  ${model.displayName || ""}`.trimEnd());
          if (model.description) console.log(`  ${model.description}`);
          if (model.supportedReasoningEfforts) console.log(`  reasoning: ${efforts}`);
          if (model.hidden) console.log("  hidden");
        }
      });
    }
    case "quota": {
      const accounts = await quota(flags.agent);
      if (accounts.every((a) => a.error)) process.exitCode = 1;
      return out(accounts, (v) => {
        for (const a of v) {
          console.log(a.agent + (a.account ? `  ${a.account}` : ""));
          if (a.error) console.log(`  could not be read: ${a.error}`);
          for (const w of a.windows ?? []) {
            const at = new Date(w.resetsAt ?? NaN);
            const resets = isNaN(at) ? w.resetsAt : at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
            console.log(`  ${`${Math.round(w.leftPercent)}%`.padStart(4)} left  ${w.name}${resets ? `, resets ${resets}` : ""}`);
          }
        }
      });
    }
    case "start": {
      let model = flags.model;
      // Codex gets the catalog's current default; the others apply their own.
      if (!model && (flags.agent ?? codex.agentOf(flags.from)) === "codex") {
        const available = await listModels();
        model = available.find((candidate) => candidate.isDefault)?.id;
        if (!model) throw new Error("model catalog did not advertise a default model; pass -m explicitly");
      }
      const t = await codex.start({
        name,
        agent: flags.agent,
        prompt: text(flags, words),
        cwd: flags.cwd,
        worktree: flags.worktree,
        from: flags.from,
        model,
        effort: flags.effort,
        mode: flags.mode,
        sandbox: flags.readOnly ? "read" : undefined,
        network: flags.net,
        addDirs: flags.addDir,
        images: flags.image,
        schema: schema(flags),
      });
      if (t.note) console.error(`note: ${t.note}`);
      if (flags.wait) return out(await t.wait(), printResult);
      const { mode } = await t.status().catch(() => ({}));
      return out({ name: t.name, id: t.id, cwd: t.cwd, mode }, (v) => console.log(`started ${v.name}  ${v.id}${v.mode ? `  (${v.mode})` : ""}\n  ${v.cwd}`));
    }
    case "ls": {
      const all = await codex.list({ archived: "all" });
      const shown = all.filter((s) => Boolean(s.archived) === Boolean(flags.faded));
      const hidden = flags.faded ? 0 : all.length - shown.length;
      out(shown, (v) => (v.length ? v.forEach(printStatus) : console.log(flags.faded ? "no faded threads" : "no threads")));
      if (hidden) console.error(`${hidden} faded; feat ls --faded shows them`);
      return;
    }
    // The plain words work too: they are what an agent tries first, and what Codex calls it.
    case "fade":
    case "archive":
    case "encore":
    case "unarchive": {
      const act = cmd === "fade" || cmd === "archive" ? codex.fade : codex.encore;
      if (!name) throw new Error(`name the threads or sessions to ${cmd}`);
      const done = [];
      for (const ref of [name, ...words]) {
        try { done.push(await act(ref)); }
        catch (err) { process.exitCode = 1; done.push({ name: ref, error: err.message }); }
      }
      return out(done, (v) => v.forEach((s) => (s.error ? console.error(`feat: ${s.name}: ${s.error}`) : console.log(`${s.changed ? "" : "already "}${s.archived ? "faded" : "back"}: ${s.title ?? s.name}`))));
    }
    case "show":
      return out(await codex.thread(name).peek(Number(flags.n ?? 15)), (v) => {
        printStatus(v);
        v.steps.forEach(printStep);
      });
    case "wait":
      return out(await codex.thread(name).wait({ timeoutMs: duration(flags.timeout) }), printResult);
    case "result":
      return out(await codex.thread(name).result(), printResult);
    case "steer":
      await codex.thread(name).steer(text(flags, words));
      return out({ steered: name }, () => console.log(`steered ${name}`));
    case "send": {
      const t = await codex.thread(name).send(text(flags, words), { schema: schema(flags), effort: flags.effort, model: flags.model, images: flags.image });
      if (t.note) console.error(`note: ${t.note}`);
      if (flags.wait) return out(await t.wait(), printResult);
      return out({ sent: name }, () => console.log(`new turn on ${name}`));
    }
    case "ask": {
      const answer = await codex.ask(name, text(flags, words), { model: flags.model, effort: flags.effort, schema: schema(flags), images: flags.image, ...(flags.timeout && { timeoutMs: duration(flags.timeout) }) });
      if (answer.state !== "completed") process.exitCode = 1;
      return out(answer, printAnswer);
    }
    case "stop": {
      const stopped = await codex.thread(name).interrupt();
      return out({ stopped }, () => console.log(stopped ? `interrupted ${name}` : `${name} was not running`));
    }
    case "diff":
      return console.log(codex.thread(name).diff({ stat: flags.stat }));
    case "forget":
      return out(codex.forget(name), (v) => console.log(`forgot ${v.name} (${v.agent} session ${v.id} remains)`));
    case "run":
      return runScript(flags, name);
    case "report": {
      const file = await report({ text: text(flags, rest), thread: flags.thread });
      return out({ report: file }, () => console.log(`recorded ${file}`));
    }
    default:
      throw new Error(`unknown command ${cmd}\n\n${HELP}`);
  }
}

try {
  await main();
} catch (err) {
  console.error(`feat: ${err.message}`);
  process.exitCode = 1;
} finally {
  await closeConnection();
}
