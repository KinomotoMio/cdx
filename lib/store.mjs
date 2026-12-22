// What feat itself keeps: which threads it started, under which name and in which directory
// (~/.feat/threads.json). The agents own everything else about a thread.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const HOME = process.env.FEAT_HOME || path.join(os.homedir(), ".feat");
const INDEX = path.join(HOME, "threads.json");

export function readIndex() {
  try {
    const entries = JSON.parse(fs.readFileSync(INDEX, "utf8"));
    if (!Array.isArray(entries)) throw new Error("expected an array");
    return entries;
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw new Error(`cannot read ${INDEX}: ${err.message}`);
  }
}

const blocked = (err) => (["EPERM", "EACCES", "EROFS"].includes(err.code)
  ? new Error(`cannot write to ${HOME}. If you are an agent whose commands run in a sandbox, run feat outside it: feat has to record threads there and reach the other agents. If you cannot, tell the user so; nothing was started.`)
  : err);

// Keep the critical section synchronous and short; never hold it across RPC calls.
export function updateIndex(change) {
  try { fs.mkdirSync(HOME, { recursive: true }); fs.accessSync(HOME, fs.constants.W_OK); }
  catch (err) { throw blocked(err); }
  const lock = `${INDEX}.lock`;
  const deadline = Date.now() + 5000;
  let fd;
  for (;;) {
    try { fd = fs.openSync(lock, "wx", 0o600); break; }
    catch (err) {
      if (err.code !== "EEXIST") throw blocked(err);
      if (Date.now() >= deadline) throw new Error(`index locked: ${lock}; check other feat processes before removing a stale lock`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  const tmp = `${INDEX}.${process.pid}.tmp`;
  try {
    const entries = change(readIndex());
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, INDEX);
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

export function findEntry(ref) {
  const entries = readIndex();
  return entries.find((e) => e.name === ref) ?? entries.find((e) => e.id === ref || e.id.startsWith(ref));
}

export function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function makeWorktree(cwd, name, agent) {
  const root = git(cwd, "rev-parse", "--show-toplevel");
  const dir = path.join(HOME, "worktrees", `${path.basename(root)}-${name}`);
  // Not feat/<name>: people name their own feature branches that way.
  const branch = `feat.${agent}/${name}`;
  git(root, "worktree", "add", "-b", branch, dir, "HEAD");
  const dirty = git(root, "status", "--porcelain");
  return { dir, branch, repo: root, note: dirty ? "uncommitted changes in the repository are not in the worktree" : null };
}

export function brief(e) {
  return { name: e.name, agent: e.agent ?? "codex", id: e.id, cwd: e.cwd, ...((e.mode || e.sandbox === "read") && { mode: e.sandbox === "read" ? "read-only" : e.mode }), ...(e.foreign && { title: e.title, startedByFeat: false }), ...(e.from && { from: e.from }), ...(e.worktree && { branch: e.worktree.branch }) };
}

export function gitStatus(cwd) {
  try {
    return git(cwd, "status", "--short").split("\n").filter(Boolean);
  } catch {
    return null;
  }
}

export function untracked(cwd) {
  const files = git(cwd, "ls-files", "--others", "--exclude-standard");
  return files ? `\n# untracked\n${files}\n` : "";
}

export function parseMaybe(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
