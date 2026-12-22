# dsh-codex-quota-handoff

**给 Codex 的 5 小时额度做一个小而克制的“断点交接器”。**

当 DSH 通过 `dsh-codex-advisor` 调用的 Codex 任务因额度耗尽停住时，这个 DSH 插件会在同一个工具结果里提醒 DSH：先把真实工程进度落盘，再写一份供**新 Codex 窗口**使用的继续任务说明。**它不发送这份说明**，由你过目后亲手转交。

> 不接账号、不绕过限额、不改 `dsh-codex-advisor`、不调用任何模型、不联网。一个纯本地、事件驱动的 Host 插件，MIT 开源。

---

## 痛点：真正贵的不是“等 5 小时”

Codex 的长任务常常在你最不希望停的时候撞上 5 小时窗口：

- **进度只在聊天里。** 任务一断，做到哪、验过什么、哪些结论还没验证，没有一份小而可信的落盘记录。
- **回旧窗口很贵，也有风险。** 旧会话太长时，续聊会重放大量历史；隔了几小时上下文缓存可能已经没了，第一句“继续”就可能先花掉一大笔额度。分享讨论里的经验也正是：**新窗口 + 小而准的恢复文件**，通常比恢复旧长对话省得多。
- **断了以后可能继续烧额度。** DSH 看到工具失败，往往会想“再试一次”“换个模型”？额度少时，这些自动重试和乒乓往返比任务本身更贵。
- **工作目录一错，整份恢复都是白做。** 实际集成中见过：调用没有显式传 `cwd`，线程被默认绑定到 DSH 的 profile 目录（如 `C:\Users\<you>\.dsh\profiles\desktop`），而不是用户在做的项目；之后显式传项目路径，又被 `allowedCwdRoots` 拒绝。**这不是模型幻觉**——模型是在准确报告实际工作目录和权限边界。根因是“默认值/回退拿错了目录”加“允许目录没有包含项目”。把进度写到 profile 里，比不写还糟。
- **人工总结容易变成第二份长上下文。** 如果恢复说明复制了半篇聊天、整份终端日志或猜测出来的“已完成”，新窗口会更贵也更不可靠。

先说边界：**恢复文件不能让旧窗口的首次上下文重放消失；真正的省法是新开窗口，只读一份小交接。** 插件也不负责恢复旧会话——它只确保额度失败后，DSH 会收到清楚、可执行的交接提醒。

## 解决什么

一句话：**当 Codex 额度失败时，把一次“继续”变成两件小而可验收的文件：`PROGRESS.md` 和 `CONTINUE.md`。**

```text
DSH 的 codex_ask / codex_poll
          │
          ▼
dsh-codex-advisor 返回 status: failed, code: CODEX_QUOTA_EXCEEDED
          │
          ▼
本插件（DSH Host 内监听 tools/post-execute）
   1. 核对工具名与结构化错误码（普通含 “quota” 的文字不算）
   2. 用 DSH workingDirectory 服务解析当前会话的真实工作区并做安全检查
   3. 在该工具结果末尾追加 MANUAL HANDOFF REQUIRED 提醒
          │
          ▼
DSH 下一眼就看到提醒：
   - 不再重试 / 不换模型绕限额
   - 在真实项目目录写 .codex-handoff/PROGRESS.md
   - 写 .codex-handoff/CONTINUE.md（给新 Codex 窗口的自包含任务说明）
   - 把两个路径告诉你，声明“没有自动发送”
          │
          ▼
你检查文件 → 新开一个 Codex 窗口 → 把 CONTINUE.md 的内容交给它
```

插件**只做监听与提醒**，不会自动写进度，因为真正知道做完了什么、证据在哪里的是当时那个 DSH 会话。它也不会自动发送 `CONTINUE.md`：没有对 `codex_ask`、邮箱、剪贴板或远程的任何发送动作。

### 它不做什么

- 不调用模型，不消耗令牌额度，不记录或修改 Codex 账号。
- 不自动重试失败调用，不切换模型，不自动续跑。
- 不替 DSH 编造进度；也不替 DSH 写 `PROGRESS.md` / `CONTINUE.md`。
- 不读取聊天全文、不保存提示词/回答、不读登录凭据、不联网。
- 不是独立系统服务或守护进程：它就是 DSH Host 内的一个监听器；DSH 不在时，没有事件可听。

## 安装

**要求**：DSH Desktop 0.3.0-rc.4（本版本验证）、Node.js 22+；实际额度失败来自 [`dsh-codex-advisor`](https://github.com/Awenforever/dsh-codex-advisor) 0.11.17 的 `codex_ask` / `codex_poll`。本包没有需安装的第三方依赖。

1. 把仓库克隆到任意本地目录（或下载 GitHub Release 里的源码压缩包并解压）。
2. 打开 DSH Desktop 的 **插件（Plugins）→ 添加插件（Add plugin）**，选择这个目录（`package.json` 所在目录）。
3. 插件页会出现 **Codex quota handoff / Codex 额度断点交接**，保持启用。
4. 打开一个新 DSH 会话，对 DSH 说：“调用 `quota_handoff_status` 看一下。” 如果工具列表里还没有，重启 DSH 后再试。

你也可以用 DSH 的插件管理接口安装本地 bundle；无需编辑全局 `cordis.patch.yml`，也不用改 `dsh-codex-advisor`。

## 怎么用：普通人版

**平时照常让 DSH 通过 `codex_ask` 使用 Codex，不用记得任何命令。**

真正触发时：

1. Codex 的 5 小时/账户用量耗尽，`codex_ask` 或 `codex_poll` 返回 `CODEX_QUOTA_EXCEEDED`。
2. 不用你操作。DSH 会在它的工具结果最后看到一段 `[codex-quota-handoff] QUOTA EXHAUSTED — MANUAL HANDOFF REQUIRED`。
3. DSH 应按照提醒，在真实项目目录写两个文件：
   - `.codex-handoff/PROGRESS.md`：目标与约束、**实际已完成且带证据**的事、改过哪些文件、运行过哪些命令/测试及结果、未验证项、阻塞、下一步。
   - `.codex-handoff/CONTINUE.md`：一份 600 字左右、能单独交给新 Codex 窗口的继续任务说明；开头是真实项目绝对路径和“只在这里工作”。
4. DSH 应把两个文件的绝对路径告诉你，并说明**不会自动发送**。
5. 你检查一下这两个文件（删去任何密钥/私人信息）。**新开一个 Codex 窗口**，把 `CONTINUE.md` 的内容交给它，并把工作目录设为 `PROGRESS.md` 所在的项目。不要让它在旧的超长窗口里“继续”，也不要沿用绑定错目录的旧线程。
6. 新窗口先读小进度文件，再按需查看关键代码/差异。旧的详细日志留作按需证据，不往新上下文里灌。

### 它会让 DSH 准备的文件大概长这样

`PROGRESS.md`（内容要短，1,200 词以内）：

``` markdown
# Progress checkpoint

## Goal and constraints
- …

## Verified done (evidence)
- [x] … — test/command: … → result
- [ ] … — UNKNOWN: not verified

## Changed files
- path: what changed, current state

## Commands/tests and results
- `…` → pass/fail + short evidence path

## Blockers / open questions
- …

## Exact next step
- …
```

`CONTINUE.md`（600 词以内、可以整段转发给新窗口）：

``` markdown
Work only in: <absolute project directory>
Read: <absolute project directory>/.codex-handoff/PROGRESS.md

Task: …
Hard constraints: …
Current state: done / not done, with the most important evidence.
Relevant files: …
First verify: …
Next deliverable: …
Not authorized: …
Do not assume anything marked UNKNOWN is true.
```

**检查点**：如果 DSH 没有生成文件，或只交了一段口头总结，别急着新开窗口；先让它按上面两点补成文件、附上路径。插件只负责提醒，不能强迫模型服从。

### 手动看状态

上下文里多了一个只读诊断工具 `quota_handoff_status`。它不联系 Codex，也不写文件，返回：

- 监听是否启用、交接目录名、可选白名单；
- 当前 DSH 会话解析到的工作区是否安全、预计的 `PROGRESS.md` / `CONTINUE.md` 路径；
- 最近一次检测到的 Codex 额度失败（工具、重置时间、短 ID、工作区检查码）；
- `automaticSend: false`（固定说明它绝不自动发送）。

一次额度失败后，`lastIncident` 会改变；插件重启后这份内存诊断信息清空，不会重新提醒旧事件。

## 工作区：不要相信“默认就在项目里”

这是本架构特意加固的一点，因为它在真实集成里确实踩过。

### 两种不同的失败

1. **默认/回退目录错了。** 调用 `codex_ask` 没传 `cwd`，以为“默认就是 DSH 会话目录/当前项目”。`dsh-codex-advisor` 的解析会先向 DSH 的 workingDirectory 服务取值，取不到可用值时会回退到配置的 cwd 或 Host 的 `process.cwd()`。会话工作目录可能本身被设成了 DSH profile，或默认链回退到 profile 根目录（如 `C:\Users\<you>\.dsh\profiles\desktop`）。现有运行记录只看到了**最终线程 cwd 确实是 profile**，未记录 resolver 的中间值，所以不能断言是哪一步回退；但无论哪一步，都不是 Codex 编造的目录。`codex_status` 显示的实际 cwd 也是那里。
2. **项目不在允许目录里。** 显式传真实项目路径时，`dsh-codex-advisor` 会检查它的 `allowedCwdRoots`；不在里面就报 `CODEX_CWD_NOT_ALLOWED`。它拒绝启动，不是 Codex “读不到”或“幻觉”。

所以 Codex 说“我只能访问当前目录、读不到你的项目”时，它可能完全正确。错的是上层默认和配置。**修复不能靠对模型说“请相信这个路径”，必须改工作目录绑定和允许范围。**

### 本插件做了什么

- 只从当前 `exec.agent` 对应的 DSH `workingDirectory.ensure` 取工作区；**没有任何 `process.cwd()` 用来选交接目录**。
- 会做 `realpath` 与包含检查；若解析到 `$DSH_HOME`（默认 `~/.dsh`）里面，判为 `DSH_HOME_WORKSPACE`，提醒变成 `WORKSPACE CHECK FAILED`，**不给出任何会让人误写进 profile 的 `.codex-handoff` 路径**。
- 如果工作区解析不到、或你在配置里设了 `workspaceRoots` 白名单而工作区不在里面，同样只报告问题、不猜路径。
- 提醒要求 `CONTINUE.md` 第一行就写真实项目的绝对路径；新窗口必须显式使用它，并提示：如果旧线程绑定了错误 cwd，需新的线程而不是复用旧线程。

### 你/部署方仍要做对的配置

1. 让 DSH 会话的工作目录是真实项目根目录（不是 DSH 安装/配置目录）。
2. 在 `dsh-codex-advisor` 的 `allowedCwdRoots` 中只加入所需项目根目录，不要加整个磁盘或 DSH profile（这是它自己的配置，本插件不会偷偷改）。
3. 调 `codex_ask(new_thread=true)` 时**显式传 `cwd: "<真实项目绝对路径>"`**；不要依赖省略 cwd。
4. 用 `codex_status` 核对该线程实际 `cwd`。若和项目不一致：停止派任务，用新的线程和正确的 `cwd`，别让 Codex 自己去“找项目”。
5. 出现 `CODEX_CWD_NOT_ALLOWED` 时，不要重试轰炸或更换成更宽的权限；让用户确认并补最小允许根目录。

## 配置（可不改）

默认值已写入 bundle：

```yaml
- id: codex-quota-handoff
  config:
    enabled: true
    handoffDir: .codex-handoff
    workspaceRoots: []
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 关掉后不监听也不注册诊断工具。 |
| `handoffDir` | `.codex-handoff` | 相对当前 DSH 会话工作区的目录；绝不能是绝对路径或 `..` 越界。 |
| `workspaceRoots` | `[]` | 可选绝对父目录列表。非空时，只有其中的工作区才能得到交接路径；这是额外范围限制，不替代 `allowedCwdRoots`。 |

如果要覆盖配置，保留你需要的全部字段；DSH 的 patch 覆盖会替换整个 `config`。

## 兼容性、限制、验证

- 编写和测试针对 DSH `0.3.0-rc.4` Host 契约；`engines.dsh` 写为 `^0.3.0-rc.4`，Node 22+。
- 本地安装验证：`plugin_manager` 返回 `application: applied` 后，实际 `quota_handoff_status` 能通过 DSH `workingDirectory` 服务返回正确项目路径和两个交接路径，`automaticSend: false`。
- 依赖上游工具的结果格式：`dsh-codex-advisor` `0.11.17` 的 `codex_ask` / `codex_poll`；本插件不导入它、不修改它。
- **只对经由这个 DSH Host 的 `codex_ask` / `codex_poll` 可见的失败触发。** 直接另开 Codex Desktop 用的会话、或 DSH Host 在工具结果返回前已崩溃，本插件不会知道。
- 它是在同一结果后面追加文字的提醒，不是硬性权限拦截；DSH 是否完全照做仍需用户看文件。它也不会自动处理新账户、新限额或重置后的续跑。
- 不保证上游未来版本的错误码/结果字段永远不变；升级 `dsh-codex-advisor` 后应跑测试并观察 `quota_handoff_status`。
- 本仓库的 `npm test` 用 Node 内置测试框架和临时假目录验证，不触网、不调用 Codex、不测量/消耗 Codex 额度。发布前完整测试与 `npm pack` 结果记录在 release notes 中。v1.0.0 发布验证**没有调用真实 Codex 触发额度耗尽**（验证环境为防网络/IP风险主动关闭了 Codex）；真实额度失败的结果格式兼容性由仿真夹具覆盖，端到端真实额度路径未验证。

详细设计、威胁模型与本次验证记录：[docs/DESIGN.md](docs/DESIGN.md)、[docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 开发与打包

```powershell
npm test
npm pack --dry-run
npm pack --pack-destination dist
```

除 Node.js 内置模块外，运行时没有依赖。`package.json` 的 `files` 明确列出交付物；测试文件不随 npm 包分发。

## 致谢与引用

本架构只使用通用平台能力，不携带任何业务项目的信息。感谢以下公开工作提供了接口约定和讨论基础：

- **[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)**（MIT）：Host 插件、`tools/post-execute` 事件、`workingDirectory` 与工具注册契约。没有 DSH 提供的这些扩展点，就不会有这种“同一工具结果里追加提醒”的零额外调用做法。
- **[dsh-codex-advisor](https://github.com/Awenforever/dsh-codex-advisor)**（MIT，作者 Awenforever）：它的 `codex_ask` / `codex_poll`、`CODEX_QUOTA_EXCEEDED` 结构化失败与配额字段是本插件的兼容目标；也感谢它让 DSH 会话可以复用本机 Codex 登录而无需额外 API key。本插件没有复制它的代码、没有修改它，也不是它的官方扩展。
- 用户分享的讨论提供了“不要重放旧长上下文、用新窗口 + 小而确定的恢复文件、避免自动重试/乒乓、区分未完成与失败”的设计动机；其中 AI 生成的外部项目与数字未经独立核实，本插件没有依赖它们。

许可证：[MIT](LICENSE)。欢迎 issue / PR，尤其欢迎来自不同 DSH 版本、不同操作系统的失败场景与测试夹具。
