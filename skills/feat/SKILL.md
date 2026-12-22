---
name: feat
description: Bring another coding agent in on the work, as in "Claude feat. Codex". Delegate work to Codex, Claude Code or Antigravity (agy) threads that keep running on their own, then look in on them, steer, stop, continue and review them with the `feat` CLI or short scripts. Also asks questions of any earlier session of theirs, or continues from it, and shows how much of each one's allowance is left. Use when well-specified engineering work can run alongside yours or in parallel, when the user wants Codex, Claude or Antigravity to do, check or give an opinion on something (use this rather than running `claude -p`, `codex exec` or `agy -p` yourself), when the answer or context lives in an earlier session of one of them, or when a raster image needs to be generated or edited (photos, illustrations, mockups, transparent cutouts), which Claude cannot do itself. This is a command-line tool, unrelated to `feat:` commit messages and feature branches.
metadata:
  version: "0.1"
---

# Delegating to Codex, Claude Code and Antigravity threads

Reply to the user in their language; this guide is in English.

`feat` starts threads in Codex (the default), Claude Code (`--agent claude`) or Antigravity (`--agent agy`) and drives them all with the same commands. A thread keeps working after the command or script that started it exits, so you can start work, do something else, and come back to it. You hand out the work, but you still own what lands. Each thread is a colleague's piece of work in progress. It has a brief, a directory it works in, a state, and eventually a result. Keep those four in view the way you would for work you assigned to a person.

If your own commands run in a sandbox, run `feat` outside it, asking for approval where that is needed. It has to write to `~/.feat` and reach the other agents, and inside a sandbox it fails before starting anything. If nobody can approve that, tell the user instead of looking for a way around it.

## What you are keeping track of

- **The brief.** The other agent sees none of your conversation. Write down what it needs: the goal, the files to read, the interfaces and invariants to keep, what is out of scope, the commands that show the work is done, and what to report. Name files and signatures, and give acceptance as commands it can run. When a result disappoints, check the brief before you blame the model.
- **The directory.** A thread edits the directory it starts in. Two threads writing the same files will overwrite each other. Give each writer its own `--worktree`, which is a branch `feat.<agent>/<name>` cut from `HEAD`. Uncommitted changes in your checkout are not in that branch. If the work depends on them, tell the user instead of committing for them. Start a thread that only investigates or reviews with `--read-only`.
- **The state.** `feat ls` and `feat show <name>` read it from the agent:
  - `running`: the thread is working.
  - `completed`: the turn finished.
  - `interrupted`: someone stopped it.
  - `failed`: the turn errored; the result carries the error.
  - `waitingOnApproval` / `waitingOnUserInput`: feat starts threads with approvals and questions off, so these should not happen. If one appears, look at the thread in the Codex app, where it is listed as `feat: <name>`.
- **The result.** The reply is the agent's account of what it did, not evidence that it worked. `gitStatus` and `feat diff <name>` show what actually changed, and the acceptance commands show whether it works. Read the diff and run those commands yourself before you integrate. Check scope: files outside what you assigned, changed interfaces, deleted or weakened tests, stubs and hard-coded values.

## Acting on a thread

The actions differ in what they do to the work in progress. Pick the one whose effect you want:

- `feat steer <name> "…"` adds guidance to the running turn without stopping it. The agent takes it in at its next step. Use it when `show` reveals drift that a sentence can correct.
- `feat stop <name>` interrupts the running turn. The thread keeps everything it learned. Use it when the direction is wrong enough that continuing wastes time, or when the user asks you to stop.
- `feat send <name> "…"` starts a new turn on a thread that is not running, usually a correction after review. It builds on the context the thread already has. If the brief itself was wrong, start a new thread with a better brief instead of arguing over several corrections.
- `feat wait <name>` blocks until the current turn ends and prints the result. Run it in your harness's background so you are notified when the turn ends, and keep working meanwhile. Look in with `feat show` rather than waiting blind through a long run.

## Two ways in

A single action is a one-line command:

```bash
feat models                         # inspect current model IDs and effort options
feat start api-auth -f brief.md --worktree -m <model-id> -e <advertised-effort>
feat show api-auth
feat wait api-auth          # in the background
feat diff api-auth
```

When the work needs composition, such as several threads in parallel, a decision based on what one of them reported, or a review loop, write a short script and run it with `feat run`. The script runs with `start`, `thread`, `ask`, `list`, `all` and `forget` in scope, top-level `await` works, and whatever it `return`s is printed as JSON. It acts on the same threads as the commands, so you can start work in a script and look at it later with `feat show`.

```bash
feat run - <<'EOF'
const { readFileSync } = await import("node:fs");
const pieces = ["queue", "store"].map(name =>
  start({ name, prompt: readFileSync(`briefs/${name}.md`, "utf8"), worktree: true, model: "<model-id-from-feat-models>", effort: "<advertised-effort>",
          schema: { type: "object", properties: { summary: { type: "string" }, risks: { type: "array", items: { type: "string" } } },
                    required: ["summary", "risks"], additionalProperties: false } }));
const threads = await Promise.all(pieces);
const results = await all(threads.map(t => () => t.wait()), { limit: 3 });
return results.map(r => ({ name: r.name, state: r.state, report: r.parsed, git: r.gitStatus }));
EOF
```

Each script run is a new process. Write a complete script for each round instead of re-running an edited earlier one, which would start its threads again. A name belongs to one thread: `start` refuses a name already in use.

### Script reference

- `start({ name, prompt, agent?: "codex" | "claude" | "agy", cwd?, worktree?, from?, model?, effort?, mode?, sandbox?: "write" | "read", network?, addDirs?, images?, schema? })` returns a thread handle as soon as the agent accepts the work. `mode` is `--mode`. Instead of it, `sandbox: "read"` is `--read-only`, and `sandbox: "write"` keeps any agent to its directory (for Antigravity that is `accept-edits`, with the limits below). `images` attaches local image files, as `-i` does on the command line.
- `ask(session, question, { model, effort, schema, images, timeoutMs })` returns `{ from, state, text, parsed, error }`.
- `archive(nameOrId, { restore })` archives a thread, or restores it; `list({ archived: true })` lists the archived ones.
- `thread(nameOrId)` returns a handle to a thread feat started earlier. `list()` returns every one with its state.
- Each handle has these methods:
  - `status()` and `peek(n)`: state, last message, and recent steps.
  - `wait({ timeoutMs })`: the result, or `null` when the timeout passes first.
  - `result()`: how the last turn ended, or `null` while it runs.
  - `steer(text)`, `interrupt()` and `send(text, { schema, effort, model, images })`.
  - `diff({ stat })`: changes in the thread's directory since the thread started.
- A result has these fields:
  - `state`, `text`, `parsed` (the reply as JSON when you passed a `schema`) and `error`.
  - `filesChanged`: files changed with the agent's editing tools only.
  - `gitStatus`: what git sees, including files written by shell commands.
  - `commands`, each with its exit code, and `durationMs`.
  - `images`: generated images with their saved `path`, `revisedPrompt` and any `failure`.
- `all(tasksOrThunks, { limit })` runs thunks with bounded concurrency and keeps the order.

## Using what another session already knows

An earlier session often holds context you would otherwise have to rebuild. feat works with any Codex, Claude Code or `agy` session on this machine, not only the ones it started. Name one by `codex:<id>`, `claude:<id>`, `agy:<id>`, a `codex://threads/<id>` link, or the id exactly as obelisk prints it (`config-<hash>:<id>` is Claude Code, `antigravity:<id>` is Antigravity).

1. **Find it.** The user usually describes a session rather than giving its id. Search with obelisk if it is installed; otherwise ask the user for the link. Try several wordings, and judge the candidates by reading around the matches, not by title alone.
2. **Read it.** If the record already answers the question, stop there. `feat show <session>` gives the state and latest steps.
3. **Ask it** when the record does not settle the matter, for example why something was rejected or what was left unverified:

   ```bash
   feat ask codex:<id> "Why did we decide against the SDK? What was never verified?"
   ```

   The question goes to a temporary read-only copy, so the original session is not changed, even if it is running. Each question starts from the original again and does not see earlier questions.
4. **Continue from it** when the work itself should go on with that context. This starts a new feat thread on the same agent that knows the whole conversation; the original stays as it was, though Codex will not delete it while the new thread exists. To move work to a different agent, `ask` first and put the answer in the new brief:

   ```bash
   feat start api-auth-2 --from codex:<id> --worktree -f next-step.md
   ```

Keep in mind:

- **Not found is not the same as never discussed.** Say what you searched. For Chinese, Japanese or Korean words, obelisk's `search()` misses text inside a sentence; match substrings with `sql()` instead, for example `sql("select session_id, count(*) n from messages where content_type = 'text' and text like ? group by session_id order by n desc limit 20", "%登录过期%")`. If obelisk warns about an incomplete inventory, recent sessions may be missing.
- **Say which session an answer came from.** If two candidates remain plausible, show both to the user instead of picking one; the wrong session answers just as confidently.
- **An answer is that session's recollection**, not a check of the current code. Verify what you are going to rely on.
- **The state of a session feat did not start can be uncertain.** Codex reports a session that is running in another app as interrupted, and `show` says so. feat does not steer, stop or add turns to such sessions.
- **A session its agent has deleted is gone.** Claude Code deletes old ones by itself. A history search may still have the text, and you can quote that as what the search returned, but the session cannot be asked, continued or replayed. Say so plainly instead of presenting the old text as its answer.
- An archived Codex session can be read as it is; `feat unarchive` it before you ask it or continue from it. Claude Code sessions are looked up in `CLAUDE_CONFIG_DIR`, `~/.claude`, and any directories listed under `claude.configDirs` in `~/.feat/config.json`; if one is not found, tell the user which directories were searched. For Antigravity, feat reaches the conversations of the `agy` command, not those of the desktop app, and cannot tell whether one is running.

## Choosing the agent, work and models

Choose another agent for something it has and you lack: context in an existing session, a tool or account it is set up with, a stronger fit for the task, or an independent view of your own work. When none of these applies, do the work yourself or use your own subagents, which is faster and cheaper.

Before a batch, or when several agents would do, run `feat quota`: it shows what is left of each agent's allowance and spends nothing. An agent close to its limit can stop halfway. Mention a low allowance to the user rather than quietly choosing someone else.

What a thread may do without asking is its mode, and that is the user's choice. Leave `--mode` out: feat then uses the user's setting in `~/.feat/config.json`, or else the agent's own configuration. `feat start` and `feat show` print the mode in effect.

- **It can be unrestricted.** In `danger-full-access` (Codex) and `bypassPermissions` (Claude Code) nothing keeps the thread in its directory, and Claude Code's `auto` can also write elsewhere and use the network. Antigravity's `auto` starts every command in a sandbox, then reviews by itself the ones that need to leave it, for the network for example, and runs those it finds safe. State the boundaries in the brief, and check for effects outside the directory as well as `feat diff`.
- **Use `--read-only` for anything that only investigates or reviews.** It prevents writes in the directory whatever the configuration says. `ask` is always read-only. System temporary folders can stay writable.
- **You may narrow a mode yourself, but widen it only when the user asks for it.** `feat help` lists each agent's modes.
- **Nobody can approve anything.** What would need a person is refused, or in an automatic mode decided by the agent's own reviewer. Work that was refused is not done; read the failed commands before you accept a result.
- `--net` and `--add-dir` matter only in modes with a sandbox: Codex's `workspace-write` and `approve-for-me`, Claude Code's `acceptEdits`, and `--read-only`. Antigravity takes `--net` only in `auto`, which reaches the network by that review anyway.

For Claude Code, the user's own Claude settings still apply to writing threads, and `--schema`, `-i`, `-m` and `-e` work as they do for Codex. Claude Code cannot generate images. In Claude Code's sandbox on macOS, `--net` works for `git`, but the system `curl` can fail to verify some certificates and Node's `fetch` needs `NODE_USE_ENV_PROXY=1`.

For Antigravity, `accept-edits` changes files with its editing tool only: commands run, but can write nothing and have no network, so builds and tests that write files fail there. `--schema` is a request that the reply may not honour (check `parsed`), and the user's own `agy` permission rules still apply. A refused action ends its turn, which feat reports as `failed` with the action's name. Model ids from `feat models --agent agy` already include the effort. Without `-m` it uses the user's default model, so check which allowance that draws on.

Codex does best with a precise contract: backend services against a given API, data models and migrations, well-specified refactors with stated invariants, tests against a spec, scripts and infra, bulk mechanical changes, or an independent second implementation or review. Keep visual frontend work, UX and copy, product judgment, and anything resting on unwritten context for yourself. A frontend task can still give Codex its non-visual plumbing behind an interface you define.

- Model availability changes over time. Before choosing a model, run `feat models` (with `--agent claude` or `--agent agy` for the others) and use the returned `id`, `description`, `isDefault`, and `supportedReasoningEfforts` fields. For Codex, `feat start` automatically uses the catalog entry marked `isDefault` when `-m` is omitted. Use `feat models --all` when a hidden model is explicitly needed.
- Treat the catalog description as the current source of truth for model positioning. Match the task to the advertised specialty and choose an advertised reasoning effort. Do not copy model names from this Skill into new briefs because they can become stale.

Two or three threads at once is usually what you can review well.

Codex and Antigravity (`agy`) can also generate and edit raster images, which Claude cannot. Both do it in ordinary feat threads. Before making one, read [references/image-generation.md](references/image-generation.md), then the page for the provider you choose.

## What must hold

- Do not give a thread more access than the user chose, whether by `--mode`, by `~/.feat/config.json` or through an agent's own configuration.
- The brief, the question and every file the other agent reads go to that agent's provider: OpenAI for Codex, Anthropic for Claude Code, Google for Antigravity. An answer from `ask` brings that session's content to yours. Keep secrets, `.env` contents and private data the user has not cleared out of both.
- A thread's report is a claim. Review its changes and run the acceptance yourself before you integrate, and tell the user what the other agent did, what you changed after review and what you verified.

## Development preview

feat is a development preview built on Codex's experimental app-server protocol Claude Code's streaming mode, parts of which are undocumented, and Antigravity's ACP server, so some failures will come from feat itself rather than from the delegated work. When the CLI or a script errors unexpectedly, reports a state that contradicts what the thread did, loses a thread, or behaves differently from this guide, record it and carry on:

```bash
feat report "steer returned ok but the thread never saw the guidance" --thread api-auth
```

Say what you did, what you expected and what happened instead, and quote the error. `--thread` attaches that thread's state and latest steps, and every report records the feat, Codex and daemon versions. A thread that did the task poorly is a matter for its brief or review, not a report. Mention to the user that you filed a report and where it is.

## Housekeeping

**Archive what nobody will want to look at again**, such as a probe, a retry that was superseded, or a small lookup whose answer you have already passed on: `feat archive <name>...`. This uses the agent's own archive, so the session leaves the user's sidebar but stays readable, `feat ls --archived` lists it, and `feat unarchive <name>` brings it back. Leave a thread alone when the user may still want to review it: it changed files, made a decision, failed in a way they should see, or they asked for it by name. If in doubt, leave it. Archive only threads you started; the user's own sessions only when they ask. Only Codex can do this from the command line. For Claude Code and Antigravity `feat archive` says so and changes nothing; do not delete or hide their sessions instead.

`feat forget <name>` removes a thread from feat's list; the agent keeps the session itself. Remove a finished worktree with `git worktree remove <dir>`, and delete its `feat.<agent>/<name>` branch once the work is merged or abandoned. The daemon starts on first use; `codex app-server daemon stop` stops it, so do not stop it while threads are running.
