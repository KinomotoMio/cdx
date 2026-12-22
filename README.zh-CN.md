# feat

[English](README.md) | 简体中文

> **Claude feat. Codex**

就像唱片封套上的写法：歌是你的，请另一位来唱一段。你正在用的 Agent 可以请来任何一家，让它动手、给意见，或者说说它在过去某个会话里知道的事。会话、权限和归档仍留在各家自己那里。

将任务委派给持久化的 Codex、Claude Code 与 Antigravity 线程，并通过单行 CLI 命令或简短的 JavaScript 脚本随时查看、引导（steer）、中断、追问和审查结果。

## 工作原理

- **三种 Agent，同一套命令：** 默认使用 Codex，`--agent claude` 使用 Claude Code，`--agent agy` 使用 Antigravity。`start`、`show`、`steer`、`send`、`wait`、`stop`、`diff`、`ask`、`models`、`quota` 和 `run` 全部通用。
- **无独立守护进程：** 对 Codex，`feat` 通过本地 Unix 控制套接字（`~/.codex/app-server-control/app-server-control.sock`，支持 `CODEX_HOME`）直接连接 Codex 的 `app-server daemon`，首次使用时会自动拉起守护进程。`feat` 命令退出后，后台线程仍会继续执行。
- **其余 Agent 每轮一个进程：** Claude Code 与 Antigravity 没有可从命令行接收消息的守护进程，因此每一轮由一个独立的小进程托管，随该轮结束而退出，事件日志位于 `~/.feat/claude/` 与 `~/.feat/agy/`。`feat` 通过 [Agent Client Protocol](https://agentclientprotocol.com) 与 Antigravity 通信。
- **轻量本地索引：** 对话内容完全由各 Agent 自己持有。`feat` 仅在 `~/.feat/threads.json`（可通过 `FEAT_HOME` 覆盖）中记录自己创建的线程名称、原生 ID、工作目录和起始提交。
- **Git Worktree 隔离：** 传入 `--worktree` 会基于当前 `HEAD` 在 `~/.feat/worktrees/<repo>-<name>` 创建独立工作树与 `feat.<agent>/<name>` 分支，让多个并行写入线程互不干扰。
- **两种调用方式：** 单次操作用 `feat <command>`，多任务编排用 `feat run` 脚本；两者操作同一批线程，可随时混用。
- **支持图像生成与编辑：** 可通过 `-i` 附加本地参考图或待编辑图片，并回收 Codex 或 Antigravity 生成的位图文件路径。

## 环境要求与安装

- **Node.js 20+**
- **Claude Code** 且已登录（`claude auth login`），用于 `--agent claude` 与 `claude:` 会话（已在 macOS 下针对 2.1.354 验证）。会话在 `CLAUDE_CONFIG_DIR` 与 `~/.claude` 中查找，其他目录请写入 `claude.configDirs`（见[配置](#配置)）
- **Antigravity CLI** 且已登录（`agy login`），用于 `--agent agy` 与 `agy:` 会话（已在 macOS 下针对 1.6.1 验证）
- **Codex CLI** 且已完成登录（`codex login`；当前原型已在 macOS/Linux 下针对 `codex-cli` 0.162 验证）

```bash
npm install
npm link        # 可选：将 `feat` 链接到全局 PATH（也可直接运行 `node bin/feat.mjs`）
feat help
```

运行隔离回归测试：

```bash
npm test
```

## 执行模式

线程可以不经询问做哪些事，直接沿用各 Agent 自己的叫法：

| Agent | 模式 |
|---|---|
| Codex | `read-only`、`workspace-write`、`approve-for-me`（越出沙箱的操作由 Codex 自动审核）、`danger-full-access` |
| Claude Code | `plan`、`acceptEdits`（命令在 Claude Code 沙箱内运行）、`auto`、`dontAsk`、`bypassPermissions` |
| Antigravity | `plan`、`accept-edits`（命令在其沙箱内运行，不能写文件或联网）、`auto`（需要离开沙箱的命令由 Antigravity 自动审核） |

在 `~/.feat/config.json` 中设置默认值：

```json
{ "codex": { "mode": "workspace-write" }, "claude": { "mode": "auto" } }
```

没有写到的 Agent 跟随它自己的配置。**如果你把 Codex 设成了完全放权，它的线程同样完全放权。** 需要你逐次批准的配置会改用该 Agent 的自动模式。`feat start` 和 `feat show` 会显示实际生效的模式，后续轮次保持不变。

## 配置

`~/.feat/config.json` 按 Agent 分节（`codex`、`claude`、`agy`），所有键都可省略，写错的键会直接报错。

```json
{
  "codex": { "mode": "workspace-write" },
  "claude": { "configDirs": ["~/work-account"], "allowAccountSwitch": true },
  "agy": { "command": ["my-wrapper", "agy"] }
}
```

| 键 | 适用 | 含义 |
|---|---|---|
| `mode` | 全部 | 新线程可以不经询问做哪些事，见[执行模式](#执行模式) |
| `command` | 全部 | 替换该 Agent 的启动命令：先写程序，再写固定的前置参数。用于 Claude Code 时必须遵循 `CLAUDE_CONFIG_DIR`，否则 `feat` 无法区分账号 |
| `configDirs` | `claude` | 其他 Claude Code 配置目录，每个账号一个 |
| `allowAccountSwitch` | `claude` | 线程所用账号已登出或额度用尽时，允许 `feat send` 换用另一个已登录账号继续；整段对话会随之发送给该账号。默认关闭 |

## 快速上手

在独立 worktree 中启动后台线程、查看进度、微调方向、审查 diff 并清理记录：

```bash
# 从任务说明文件启动线程，使用独立 git worktree
feat models                         # 查看当前模型 ID 与 reasoning effort
feat start api-auth -f brief.md --worktree -m <model-id> -e <advertised-effort>

# 查看所有线程状态与最近执行步骤
feat ls
feat show api-auth

# 在不打断当前轮次的情况下向运行中的线程补充指令
feat steer api-auth "保持对现有 session token 格式的向后兼容"

# 等待当前轮次结束，并查看任务启动以来的全部代码变更
feat wait api-auth
feat diff api-auth

# 在同一线程上发起新一轮修改，或将其从 feat 索引中移除
feat send api-auth "补充过期 token 的单元测试" --wait
feat forget api-auth
```

## CLI 命令速查

| 命令 | 说明 |
| --- | --- |
| `feat start <name> [prompt]` | 启动新线程（支持 `--agent codex\|claude\|agy`、`-f file`、`-C dir`、`--worktree`、`--from session`、`-m model`、`-e effort`、`--mode mode`、`--read-only`、`--net`、`--add-dir dir`、`-i image`、`--schema file.json`、`--wait`）。不传 `-m` 时使用当前模型列表中的默认模型。 |
| `feat ls` | 列出 `feat` 启动的线程及其当前状态 |
| `feat models [--agent name] [--all] [--provider id]` | 列出某个 Agent 当前可用的模型（`--all` 包含 Codex 的隐藏模型） |
| `feat quota [--agent name]` | 按已登录账号显示各 Agent 的剩余额度，不会启动任何任务 |
| `feat show <name\|session> [-n 15]` | 查看线程状态及最近 `n` 步执行记录，也可查看并非由 `feat` 启动的会话 |
| `feat wait <name> [--timeout 30m]` | 阻塞等待当前轮次结束并输出结果 |
| `feat result <name>` | 查看上一轮次的结束状态与输出 |
| `feat steer <name> <text\|-f file>` | 向正在运行的轮次追加引导信息（不中断执行） |
| `feat send <name> <text\|-f file>` | 在已停止的线程上发起新一轮对话（支持 `-i image`、`--schema file.json`、`-m`、`-e`、`--wait`） |
| `feat ask <session> <问题\|-f file>` | 向任意会话提问（用 `codex:<id>`、`claude:<id>`、`agy:<id>` 或 `codex://threads/` 链接），问的是临时只读副本，原会话不变（`-m`、`-e`、`--schema`、`--timeout 10m`）。 |
| `feat stop <name>` | 中断当前正在运行的轮次 |
| `feat diff <name> [--stat]` | 查看线程启动以来的已提交与未提交变更 |
| `feat fade <name\|session>...` | 淡出：放入该 Agent 自己的归档，内容仍可读取，`feat ls --faded` 查看。仅支持 Codex，Claude Code 与 Antigravity 没有提供对应命令。`feat archive` 等价 |
| `feat encore <name\|session>...` | 返场：恢复已归档的会话，不会重新运行。`feat unarchive` 等价 |
| `feat forget <name>` | 从 `feat` 索引中移除该线程（Codex 内部仍保留原线程） |
| `feat run <script.mjs \| - \| -e code>` | 运行内置 `start`、`thread`、`ask`、`list`、`all`、`fade`、`encore`、`forget` 的异步脚本 |
| `feat report <text\|-f file> [--thread name]` | 将 `feat` 自身的问题诊断报告记录到 `~/.feat/reports/` |

所有命令均可加 `--json` 输出机器可读的 JSON；提示词与消息文本也支持通过 `stdin` 管道传入。

## 使用 `feat run` 编排脚本

需要并行分发多个子任务、约束 JSON Schema 输出或编写多轮审查循环时，可使用 `feat run`。脚本内支持顶层 `await`，`return` 的值会自动序列化为 JSON 输出：

```bash
feat run - <<'EOF'
const jobs = ["queue", "store"].map((name) =>
  start({
    name,
    prompt: `按 SPEC.md 实现 ${name} 模块并运行 npm test。`,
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

## Agent Skill 集成

[`skills/feat/`](skills/feat/SKILL.md) 提供了面向编程 Agent（如 Claude Code、Antigravity 等）的完整技能说明，涵盖任务简报（brief）编写规范、worktree 并发隔离、代码审查流程以及[位图生成与编辑指南](skills/feat/references/image-generation.md)。

将其软链接到对应 Agent 的技能目录即可启用：

```bash
# 示例：Claude Code
ln -s "$(pwd)/skills/feat" ~/.claude/skills/feat

# 示例：Antigravity
ln -s "$(pwd)/skills/feat" ~/.gemini/config/skills/feat
```

## 从 cdx 迁移

`feat` 原名 `cdx`。要保留线程和设置，请在没有线程运行时执行 `mv ~/.cdx ~/.feat`，再重新运行 `npm link` 并更换 Skill 的软链接。新分支命名为 `feat.<agent>/<name>`，已有分支名称不变。

## 可靠性说明

- **其他会话只读：** 对并非由 `feat` 启动的会话，`feat` 只能查看（`show`、`result`）、提问（`ask`）或从中另起任务（`start --from`），不会引导、停止或追加轮次。若该会话正在其他应用中运行，Codex 会将其报告为已中断，`show` 会注明这一不确定性。由 `--from` 派生的线程存在期间，Codex 不允许删除原会话。
- **权限跟随你的设置，只会更窄：** 线程使用各 Agent 自己的模式，依次取自 `--mode`、`~/.feat/config.json` 中的设置、你对该 Agent 的配置（见[执行模式](#执行模式)）。无论怎么配置，`--read-only` 和 `ask` 都不会写入工作目录。无人值守时没有人能批准操作，因此 `feat` 不会让线程停下来等待批准。
- **基线提交对比：** 新启动的任务会记录起始 `HEAD` 提交，`feat diff` 会同时包含后续新增提交与工作区未提交变更；无基线记录的旧任务则与当前 `HEAD` 对比。若多个写入者共用同一目录，diff 可能包含其他写入者的改动。
- **异常启动保留现场：** 启动失败或超时的任务会保留在 `~/.feat/threads.json` 中（标记为 `pending:<name>` 或 `failed-or-unknown`），不会被静默丢弃。重发或 `forget` 前请先用 `feat show` / `feat result` 检查，因为超时的请求可能已被服务端接收；对应的 worktree 也会保留以便恢复。
- **RPC 超时与不自动重放：** 单次 RPC 调用超时时间为 30 秒。后续命令会自动重连，但所有写操作绝不会在后台自动重放。
- **文件锁与原子写入：** `threads.json` 更新采用锁文件（`threads.json.lock`）加临时文件原子替换。若进程在持锁期间崩溃，请先确认没有其他活跃的 `feat` 写入进程，再手动删除残留锁文件。

## 开源协议

[MIT](LICENSE)
