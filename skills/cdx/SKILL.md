---
name: cdx
description: Delegate work to Codex threads that keep running in Codex's own app-server, then look in on them, steer, stop, continue and review them with the `cdx` CLI or short scripts. Also asks questions of any earlier Codex session, or continues from it. Use when a well-specified piece of engineering work can run alongside what you are doing, when several independent pieces can run in parallel, when the user asks to hand something to Codex, when the answer or context lives in an earlier Codex session, or when a raster image needs to be generated or edited (photos, illustrations, mockups, textures, transparent cutouts), which Claude cannot do itself.
metadata:
  version: "0.1"
---

# Delegating to Codex threads

Reply to the user in their language; this guide is in English.

`cdx` starts Codex threads in Codex's app-server daemon. A thread keeps working after the command or script that started it exits, so you can start work, do something else, and come back to it. You hand out the work, but you still own what lands. Each thread is a colleague's piece of work in progress. It has a brief, a directory it works in, a state, and eventually a result. Keep those four in view the way you would for work you assigned to a person.

## What you are keeping track of

- **The brief.** Codex sees none of your conversation. Write down what it needs: the goal, the files to read, the interfaces and invariants to keep, what is out of scope, the commands that show the work is done, and what to report. Name files and signatures, and give acceptance as commands it can run. When a result disappoints, check the brief before you blame the model.
- **The directory.** A thread edits the directory it starts in. Two threads writing the same files will overwrite each other. Give each writer its own `--worktree`, which is a branch `cdx/<name>` cut from `HEAD`. Uncommitted changes in your checkout are not in that branch. If the work depends on them, tell the user instead of committing for them. Start a thread that only investigates or reviews with `--read-only`.
- **The state.** `cdx ls` and `cdx show <name>` read it from Codex:
  - `running`: the thread is working.
  - `completed`: the turn finished.
  - `interrupted`: someone stopped it.
  - `failed`: the turn errored; the result carries the error.
  - `waitingOnApproval` / `waitingOnUserInput`: cdx starts threads with approvals and questions off, so these should not happen. If one appears, look at the thread in the Codex app, where it is listed as `cdx: <name>`.
- **The result.** The reply is Codex's account of what it did, not evidence that it worked. `gitStatus` and `cdx diff <name>` show what actually changed, and the acceptance commands show whether it works. Read the diff and run those commands yourself before you integrate. Check scope: files outside what you assigned, changed interfaces, deleted or weakened tests, stubs and hard-coded values.

## Acting on a thread

The actions differ in what they do to the work in progress. Pick the one whose effect you want:

- `cdx steer <name> "…"` adds guidance to the running turn without stopping it. Codex takes it in at its next step. Use it when `show` reveals drift that a sentence can correct.
- `cdx stop <name>` interrupts the running turn. The thread keeps everything it learned. Use it when the direction is wrong enough that continuing wastes time, or when the user asks you to stop.
- `cdx send <name> "…"` starts a new turn on a thread that is not running, usually a correction after review. It builds on the context Codex already has. If the brief itself was wrong, start a new thread with a better brief instead of arguing over several corrections.
- `cdx wait <name>` blocks until the current turn ends and prints the result. Run it in your harness's background so you are notified when the turn ends, and keep working meanwhile. Look in with `cdx show` rather than waiting blind through a long run.

## Two ways in

A single action is a one-line command:

```bash
cdx models                         # inspect current model IDs and effort options
cdx start api-auth -f brief.md --worktree -m <model-id> -e <advertised-effort>
cdx show api-auth
cdx wait api-auth          # in the background
cdx diff api-auth
```

When the work needs composition, such as several threads in parallel, a decision based on what one of them reported, or a review loop, write a short script and run it with `cdx run`. The script runs with `start`, `thread`, `ask`, `list`, `all` and `forget` in scope, top-level `await` works, and whatever it `return`s is printed as JSON. It acts on the same threads as the commands, so you can start work in a script and look at it later with `cdx show`.

```bash
cdx run - <<'EOF'
const { readFileSync } = await import("node:fs");
const pieces = ["queue", "store"].map(name =>
  start({ name, prompt: readFileSync(`briefs/${name}.md`, "utf8"), worktree: true, model: "<model-id-from-cdx-models>", effort: "<advertised-effort>",
          schema: { type: "object", properties: { summary: { type: "string" }, risks: { type: "array", items: { type: "string" } } },
                    required: ["summary", "risks"], additionalProperties: false } }));
const threads = await Promise.all(pieces);
const results = await all(threads.map(t => () => t.wait()), { limit: 3 });
return results.map(r => ({ name: r.name, state: r.state, report: r.parsed, git: r.gitStatus }));
EOF
```

Each script run is a new process. Write a complete script for each round instead of re-running an edited earlier one, which would start its threads again. A name belongs to one thread: `start` refuses a name already in use.

### Script reference

- `start({ name, prompt, cwd?, worktree?, from?, model?, effort?, sandbox?: "write" | "read", network?, addDirs?, images?, schema? })` returns a thread handle as soon as Codex accepts the work. `images` attaches local image files, as `-i` does on the command line.
- `ask(session, question, { model, effort, schema, images, timeoutMs })` returns `{ from, state, text, parsed, error }`.
- `thread(nameOrId)` returns a handle to a thread cdx started earlier. `list()` returns every one with its state.
- Each handle has these methods:
  - `status()` and `peek(n)`: state, last message, and recent steps.
  - `wait({ timeoutMs })`: the result, or `null` when the timeout passes first.
  - `result()`: how the last turn ended, or `null` while it runs.
  - `steer(text)`, `interrupt()` and `send(text, { schema, effort, model, images })`.
  - `diff({ stat })`: changes in the thread's directory since the thread started.
- A result has these fields:
  - `state`, `text`, `parsed` (the reply as JSON when you passed a `schema`) and `error`.
  - `filesChanged`: Codex's patch edits only.
  - `gitStatus`: what git sees, including files written by shell commands.
  - `commands`, each with its exit code, and `durationMs`.
  - `images`: generated images with their saved `path`, `revisedPrompt` and any `failure`.
- `all(tasksOrThunks, { limit })` runs thunks with bounded concurrency and keeps the order.

## Using what another session already knows

An earlier Codex session often holds context you would otherwise have to rebuild. cdx works with any Codex session, not only the ones it started. Sessions are named by id (`codex:<id>` as obelisk prints it, a `codex://threads/<id>` link, or the bare id).

1. **Find it.** The user usually describes a session rather than giving its id. Search with obelisk if it is installed; otherwise ask the user for the link. Try several wordings, and judge the candidates by reading around the matches, not by title alone.
2. **Read it.** If the record already answers the question, stop there. `cdx show <session>` gives the state and latest steps.
3. **Ask it** when the record does not settle the matter, for example why something was rejected or what was left unverified:

   ```bash
   cdx ask codex:<id> "Why did we decide against the SDK? What was never verified?"
   ```

   The question goes to a temporary read-only copy, so the original session is not changed, even if it is running. Each question starts from the original again and does not see earlier questions.
4. **Continue from it** when the work itself should go on with that context. This starts a new cdx thread that knows the whole conversation; the original stays as it was, though Codex will not delete it while the new thread exists:

   ```bash
   cdx start api-auth-2 --from codex:<id> --worktree -f next-step.md
   ```

Keep in mind:

- **Not found is not the same as never discussed.** Say what you searched. For Chinese, Japanese or Korean words, obelisk's `search()` misses text inside a sentence; match substrings with `sql()` instead, for example `sql("select session_id, count(*) n from messages where content_type = 'text' and text like ? group by session_id order by n desc limit 20", "%登录过期%")`. If obelisk warns about an incomplete inventory, recent sessions may be missing.
- **Say which session an answer came from.** If two candidates remain plausible, show both to the user instead of picking one; the wrong session answers just as confidently.
- **An answer is that session's recollection**, not a check of the current code. Verify what you are going to rely on.
- **The state of a session cdx did not start can be uncertain.** Codex reports a session that is running in another app as interrupted, and `show` says so. cdx does not steer, stop or add turns to such sessions.
- An archived session must be unarchived by the user first. `ask` supports Codex sessions only for now.

## Choosing work and models

Codex does best with a precise contract: backend services against a given API, data models and migrations, well-specified refactors with stated invariants, tests against a spec, scripts and infra, bulk mechanical changes, or an independent second implementation or review. Keep visual frontend work, UX and copy, product judgment, and anything resting on unwritten context for yourself. A frontend task can still give Codex its non-visual plumbing behind an interface you define.

- Model availability changes over time. Before choosing a model, run `cdx models` and use the returned `id`, `description`, `isDefault`, and `supportedReasoningEfforts` fields. `cdx start` automatically uses the catalog entry marked `isDefault` when `-m` is omitted. Use `cdx models --all` when a hidden model is explicitly needed.
- Treat the catalog description as the current source of truth for model positioning. Match the task to the advertised specialty and choose an advertised reasoning effort. Do not copy model names from this Skill into new briefs because they can become stale.

Two or three threads at once is usually what you can review well.

Codex can also generate and edit raster images, which Claude cannot. Before starting an image thread, read [references/image-generation.md](references/image-generation.md).

## What must hold

- cdx offers no full-access sandbox. Do not work around that through Codex configuration.
- The brief and every file Codex reads go to OpenAI. Keep secrets, `.env` contents and private data the user has not cleared out of both.
- A thread's report is a claim. Review its changes and run the acceptance yourself before you integrate, and tell the user what Codex did, what you changed after review and what you verified.

## Development preview

cdx is a development preview built on Codex's experimental app-server protocol, so some failures will come from cdx itself rather than from the delegated work. When the CLI or a script errors unexpectedly, reports a state that contradicts what the thread did, loses a thread, or behaves differently from this guide, record it and carry on:

```bash
cdx report "steer returned ok but the thread never saw the guidance" --thread api-auth
```

Say what you did, what you expected and what happened instead, and quote the error. `--thread` attaches that thread's state and latest steps, and every report records the cdx, Codex and daemon versions. A thread that did the task poorly is a matter for its brief or review, not a report. Mention to the user that you filed a report and where it is.

## Housekeeping

`cdx forget <name>` removes a thread from cdx's list; Codex keeps the thread itself. Remove a finished worktree with `git worktree remove <dir>`, and delete its `cdx/<name>` branch once the work is merged or abandoned. The daemon starts on first use; `codex app-server daemon stop` stops it, so do not stop it while threads are running.
