# Scripting threads with `feat run`

A script fits when the work needs composition: several threads in parallel, a decision based on what one of them reported, or a review loop. It runs with `start`, `thread`, `ask`, `list`, `all`, `fade`, `encore` and `forget` in scope, top-level `await` works, and whatever it `return`s is printed as JSON. It acts on the same threads as the commands, so you can start work in a script and look at it later with `feat show`.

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

## Reference

- `start({ name, prompt, agent?: "codex" | "claude" | "agy", cwd?, worktree?, from?, model?, effort?, mode?, sandbox?: "write" | "read", network?, addDirs?, images?, schema? })` returns a thread handle as soon as the agent accepts the work. `mode` is `--mode`. Instead of it, `sandbox: "read"` is `--read-only`, and `sandbox: "write"` keeps any agent to its directory (for Antigravity that is `accept-edits`, with the limits below). `images` attaches local image files, as `-i` does on the command line.
- `ask(session, question, { model, effort, schema, images, timeoutMs })` returns `{ from, state, text, parsed, error }`.
- `fade(nameOrId)` archives a finished thread and `encore(nameOrId)` brings it back; `list({ archived: true })` lists the archived ones.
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
