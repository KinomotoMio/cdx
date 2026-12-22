# feat

English | [简体中文](README.zh-CN.md)

> **Claude feat. Codex**

As on a record sleeve: the work is yours, and another agent comes in for a part. Whichever agent you are using can bring in any other, to do something, to give a second opinion, or to say what it knows from an earlier session. Each one keeps its own sessions, permissions and archive.

Delegate work to persistent Codex, Claude Code and Antigravity threads, then inspect, steer, stop, continue, and review them from a one-line CLI command or a short JavaScript script.

## How it works

- **Three agents, one set of commands:** Codex is the default; `--agent claude` uses Claude Code and `--agent agy` uses Antigravity. `start`, `show`, `steer`, `send`, `wait`, `stop`, `diff`, `ask`, `models`, `quota`, and `run` work for all of them.
- **No custom daemon:** For Codex, `feat` talks to its `app-server daemon` over its local Unix control socket (`~/.codex/app-server-control/app-server-control.sock`, respecting `CODEX_HOME`), starting the daemon on first use if needed. Threads keep running after `feat` exits.
- **One process per turn elsewhere:** Claude Code and Antigravity have no daemon that accepts messages from a shell, so each of their turns runs under its own small detached process, which exits with the turn. Event logs are in `~/.feat/claude/` and `~/.feat/agy/`. `feat` speaks to Antigravity over the [Agent Client Protocol](https://agentclientprotocol.com).
- **Thin local index:** The agents own every conversation. `feat` only records which threads it started—name, native thread ID, working directory, and baseline commit—in `~/.feat/threads.json` (`FEAT_HOME` overrides this directory).
- **Isolated git worktrees:** Passing `--worktree` creates a dedicated worktree under `~/.feat/worktrees/<repo>-<name>` on branch `feat.<agent>/<name>` cut from `HEAD`, so parallel threads can edit without stepping on each other.
- **Two ways in:** Use `feat <command>` for single operations and `feat run` to orchestrate multiple threads in JavaScript. Both act on the same threads.
- **Images as well as code:** Threads can attach local reference/target images (`-i`) and return raster images generated or edited by Codex or Antigravity.

## Requirements & setup

- **Node.js 20+**
- **Claude Code** signed in via `claude auth login`, for `--agent claude` and `claude:` sessions (checked against 2.1.354 on macOS). Sessions are looked up in `CLAUDE_CONFIG_DIR` and `~/.claude`; list any others under `claude.configDirs` (see [Settings](#settings))
- **Antigravity CLI** signed in via `agy login`, for `--agent agy` and `agy:` sessions (checked against 1.6.1 on macOS)
- **Codex CLI** signed in via `codex login` (prototype checked against `codex-cli` 0.162 on macOS/Linux)

```bash
npm install
npm link        # optional: puts `feat` on your PATH (otherwise run `node bin/feat.mjs`)
feat help
```

Run the isolated regression suite with:

```bash
npm test
```

## Modes

What a thread may do without asking goes by each agent's own names:

| Agent | Modes |
|---|---|
| Codex | `read-only`, `workspace-write`, `approve-for-me` (Codex reviews what leaves the sandbox), `danger-full-access` |
| Claude Code | `plan`, `acceptEdits` (commands run in Claude Code's sandbox), `auto`, `dontAsk`, `bypassPermissions` |
| Antigravity | `plan`, `accept-edits` (commands run in its sandbox and cannot write or use the network), `auto` (Antigravity reviews what leaves the sandbox) |

Set defaults in `~/.feat/config.json`:

```json
{ "codex": { "mode": "workspace-write" }, "claude": { "mode": "auto" } }
```

An agent you leave out follows its own configuration. **If you have set Codex to full access, its threads get full access too.** A configuration that waits for your approval becomes the agent's automatic mode. `feat start` and `feat show` print the mode in effect, and a thread keeps its mode for later turns.

## Settings

`~/.feat/config.json` has one section per agent (`codex`, `claude`, `agy`). Every key is optional, and an unknown one is reported rather than ignored.

```json
{
  "codex": { "mode": "workspace-write" },
  "claude": { "configDirs": ["~/work-account"], "allowAccountSwitch": true },
  "agy": { "command": ["my-wrapper", "agy"] }
}
```

| Key | Agents | Meaning |
|---|---|---|
| `mode` | all | What new threads may do without asking; see [Modes](#modes) |
| `command` | all | What to run instead of the agent's usual command, as a program followed by leading arguments. For Claude Code it must respect `CLAUDE_CONFIG_DIR`, or `feat` cannot tell accounts apart |
| `configDirs` | `claude` | More Claude Code configuration directories, one per account |
| `allowAccountSwitch` | `claude` | When a thread's own account is signed out or has hit its limit, let `feat send` continue with another signed-in account. That account then receives the whole conversation. Off by default |

## Quick start

Start a task in its own git worktree, check on its progress, review the diff, and clean up:

```bash
# Start a background thread from a brief file in an isolated worktree
feat models                         # inspect current model IDs and effort options
feat start api-auth -f brief.md --worktree -m <model-id> -e <advertised-effort>

# Inspect active threads and recent steps
feat ls
feat show api-auth

# Nudge a running turn without interrupting it
feat steer api-auth "Keep backwards compatibility for existing session tokens"

# Wait for the turn to finish and inspect all changes since task start
feat wait api-auth
feat diff api-auth

# Ask for a follow-up turn on the same thread, or drop it from feat's index
feat send api-auth "Add a unit test for expired tokens" --wait
feat forget api-auth
```

## CLI reference

| Command | Description |
| --- | --- |
| `feat start <name> [prompt]` | Start a thread (`--agent codex\|claude\|agy`, `-f file`, `-C dir`, `--worktree`, `--from session`, `-m model`, `-e effort`, `--mode mode`, `--read-only`, `--net`, `--add-dir dir`, `-i image`, `--schema file.json`, `--wait`). Without `-m`, it uses the current catalog default. |
| `feat ls` | List threads started by `feat` with their current state |
| `feat models [--agent name] [--all] [--provider id]` | List the models an agent currently offers (`--all` includes Codex's hidden ones) |
| `feat quota [--agent name]` | Show how much of each agent's allowance is left, per signed-in account. Starts no turn |
| `feat show <name\|session> [-n 15]` | Show thread state and its latest `n` steps; also works on sessions `feat` did not start |
| `feat wait <name> [--timeout 30m]` | Block until the current turn finishes and print its result |
| `feat result <name>` | Print how the last turn ended |
| `feat steer <name> <text\|-f file>` | Add guidance to a running turn without stopping it |
| `feat send <name> <text\|-f file>` | Start a new turn on a stopped thread (`-i image`, `--schema file.json`, `-m`, `-e`, `--wait`) |
| `feat ask <session> <question\|-f file>` | Ask any session (`codex:<id>`, `claude:<id>`, `agy:<id>`, or a `codex://threads/` link) through a temporary read-only copy (`-m`, `-e`, `--schema`, `--timeout 10m`). The original is not changed. |
| `feat stop <name>` | Interrupt the running turn |
| `feat diff <name> [--stat]` | Show committed and uncommitted changes since the thread started |
| `feat fade <name\|session>...` | Put sessions into the agent's own archive, where they stay readable; `feat ls --faded` lists them. Codex only: Claude Code and Antigravity offer no command for it. `feat archive` does the same |
| `feat encore <name\|session>...` | Bring archived sessions back, without running anything. `feat unarchive` does the same |
| `feat forget <name>` | Remove the thread from `feat`'s index (Codex keeps the underlying thread) |
| `feat run <script.mjs \| - \| -e code>` | Run an async script with `start`, `thread`, `ask`, `list`, `all`, `fade`, `encore`, and `forget` in scope |
| `feat report <text\|-f file> [--thread name]` | Save a diagnostic report for `feat` itself under `~/.feat/reports/` |

Pass `--json` to any command for machine-readable JSON output. Prompts and messages can also be piped via `stdin`.

## Scripting with `feat run`

When fanning out across parallel tasks, enforcing structured JSON output (`schema`), or running multi-step review loops, use `feat run`. Top-level `await` is supported, and any returned value is printed as JSON:

```bash
feat run - <<'EOF'
const jobs = ["queue", "store"].map((name) =>
  start({
    name,
    prompt: `Implement the ${name} module according to SPEC.md and run npm test.`,
    worktree: true,
    sandbox: "write",
    schema: {
      type: "object",
      properties: {
        summary: { type: "string" },
        risks: { type: "array", items: { type: "string" } },
      },
      required: ["summary", "risks"],
      additionalProperties: false,
    },
  })
);

const threads = await Promise.all(jobs);
const results = await all(threads.map((t) => () => t.wait()), { limit: 2 });
return results.map((r) => ({ name: r.name, state: r.state, report: r.parsed, git: r.gitStatus }));
EOF
```

## Agent skill

[`skills/feat/`](skills/feat/SKILL.md) packages `feat` as a reusable skill for coding agents (such as Claude Code, Antigravity, or Cursor), including guidance on writing self-contained briefs, worktree isolation, reviewing diffs, and [generating/editing raster images](skills/feat/references/image-generation.md).

Symlink it into your agent's skill directory to enable it:

```bash
# Example: Claude Code
ln -s "$(pwd)/skills/feat" ~/.claude/skills/feat

# Example: Antigravity
ln -s "$(pwd)/skills/feat" ~/.gemini/config/skills/feat
```

## Coming from cdx

`feat` was called `cdx`. To keep your threads and settings, run `mv ~/.cdx ~/.feat` while no thread is running, then `npm link` again and replace the skill's symlink. Branches are now named `feat.<agent>/<name>`; existing ones keep their names.

## Reliability notes

- **Other sessions are read-only:** For a session `feat` did not start, it can look (`show`, `result`), ask (`ask`), or start new work from it (`start --from`), but never steers, stops, or adds turns. Codex reports a session running in another app as interrupted; `show` marks that uncertainty. Codex will not delete a session while a thread made with `--from` still exists.
- **Your permissions, or narrower:** A thread runs in the agent's own mode, chosen by `--mode`, then by your settings in `~/.feat/config.json`, then by your configuration of that agent (see [Modes](#modes)). `--read-only` and `ask` never write in the working directory, whatever the configuration says. Nobody is there to approve anything, so feat never leaves a thread waiting for it.
- **Baseline diffs:** New tasks record their starting `HEAD` commit; `feat diff` includes both subsequent commits and uncommitted working-tree changes. Older entries without a recorded baseline compare against `HEAD`. Diffs in shared directories may include other writers' changes.
- **Uncertain startups stay inspectable:** Failed or timed-out starts remain in `~/.feat/threads.json` (`pending:<name>` or `failed-or-unknown`) rather than being silently discarded. Check `feat show` / `feat result` before retrying or forgetting—a timed-out RPC may still have reached the daemon. Worktrees are retained for recovery.
- **Timeouts & no auto-replay:** RPC calls time out after 30 seconds. Subsequent commands reconnect automatically, and mutations are never replayed behind your back.
- **Locked atomic index writes:** Updates to `threads.json` use a lockfile (`threads.json.lock`) and atomic rename. If a process crashes mid-write, confirm no other `feat` process is active before removing a stale lockfile.

## License

[MIT](LICENSE)
