# dsh-codex-quota-handoff

**给 Codex 的 5 小时额度做断点交接，并在你授权后循环续跑。**

**v1.5.0 支持双入口**：一是 DSH 通过内置 Advisor 的 `codex_ask` / `codex_poll` 调用 Codex；二是用户直接在 Codex Desktop 窗口里开始任务，由 **Codex PostModelRequest Hook → 本机文件 spool → DSH** 带回额度失败。DSH 随后读取 Codex 转录、写 `PROGRESS.md`、`CONTINUE.md` 和 `MANIFEST.json`，并通过硬合同校验。默认手动：由用户检查后亲手交给**同工作区的新 Codex 线程/窗口**。在 **Codex Advisor 卡片下端的开关**显式授权后，自动模式必须等三件套通过合同 v1.0.0，才等 `resetAt + 1 分钟`（没有 reset 时间时回退到失败后 5 小时 01 分钟）；到点唤醒已授权的 DSH 会话，由它调用 `codex_ask(new_thread:true)` 启动**新线程**，不使用原额度耗尽线程。下一次额度失败时重复同一循环。

**下载包直接包含**我们维护的 `chunbo824-tech/dsh-codex-advisor` fork v0.15.0（工具、侧栏卡片、Codex 轨迹、交接文件门控和新线程自动续跑），不需要另装 Advisor。quota 监听层与 Codex 文件桥都是本地的：不接账号、不绕过限额。内置 Advisor 使用你已有的 Codex 登录走官方 app-server；不会切换代理。直接 Codex 入口不发送完整聊天或提示词给 DSH 桥，只发 session/turn/cwd/resetAt 等元数据和转录路径。

**v1.5.0 的新窗口交接硬规范**（详见 [HANDOFF-CONTRACT.md](docs/HANDOFF-CONTRACT.md)）：`PROGRESS.md` + `CONTINUE.md` + `MANIFEST.json` 三件套。文件必须有同一个 incident 身份、项目目标/约束、真实权威输入的 SHA-256、阶段、完整任务状态桶、已验证证据/未验证项、下一步和两份正文的字节数与 SHA-256；必须有七个固定 PROGRESS 标题和五个固定 CONTINUE 标题；占位符、旧文件（mtime 不新于失败时刻）、伪哈希、缺字段、文件间不一致全部拒绝。新增 `quota_handoff_template` 和 `quota_handoff_validate` 工具，手动提醒与外部 Hook 的 DSH 写入提示都要求生成三件套并通过校验。Advisor 自动模式在 `checkAutoHandoffs` 与到点唤醒前都调用同一 validator；仅存在非空文件不再足以建立等待或发送。该门控是**内容/结构与完整性硬校验**，仍不能单独证明文字真实，未知必须如实标为未验证。

> **v1.5.0 安全边界。** 外部 Codex Hook 文件桥**默认关闭**；显式配置 `externalBridge:true` 时必须同时提供非空的 `workspaceRoots` 允许目录。自动改写 `$CODEX_HOME/hooks.json` 也默认禁用，只有用户在 DSH 配置界面显式设置 `allowHookSetup:true` 后，或按 `manualCodexHookGuide()` 手动配置，才能安装/移除；模型自行传 `userApproved:true` 不构成授权。Codex 自身的 Hooks 审查/信任仍是独立安全步骤。活动 DSH HTTP 路由依赖 `connection.admit` 的所有者身份验证，缺失连接层时拒绝。Hook 只能标记为已安装，信任状态由 Codex 界面确认。v1.4.0 的旧 npm 包未重写，按修复前产物对待。

---

## 痛点：真正贵的不是“等 5 小时”

Codex 的长任务常常在你最不希望停的时候撞上 5 小时窗口：

- **进度只在聊天里。** 任务一断，做到哪、验过什么、哪些结论还没验证，没有一份小而可信的落盘记录。
- **回旧窗口很贵，也有风险。** 旧会话太长时，续聊会重放大量历史；隔了几小时上下文缓存可能已经没了，第一句“继续”就可能先花掉一大笔额度。分享讨论里的经验也正是：**新窗口 + 小而准的恢复文件**，通常比恢复旧长对话省得多。
- **断了以后可能继续烧额度。** DSH 看到工具失败，往往会想“再试一次”“换个模型”？额度少时，这些自动重试和乒乓往返比任务本身更贵。
- **工作目录一错，整份恢复都是白做。** 实际集成中见过：调用没有显式传 `cwd`，线程被默认绑定到 DSH 的 profile 目录（如 `C:\Users\<you>\.dsh\profiles\desktop`），而不是用户在做的项目；之后在我们使用的 fork 中显式传项目路径，又被 `allowedCwdRoots` 拒绝。**这不是模型幻觉**——模型是在准确报告实际工作目录和权限边界。根因是“默认值/回退拿错了目录”加“允许目录没有包含项目”。把进度写到 profile 里，比不写还糟。
- **人工总结容易变成第二份长上下文。** 如果恢复说明复制了半篇聊天、整份终端日志或猜测出来的“已完成”，新窗口会更贵也更不可靠。

先说边界：**恢复文件不能让旧窗口的首次上下文重放消失；真正的省法是新开窗口，只读一份小交接。** 插件也不负责恢复旧会话——它只确保额度失败后，DSH 会收到清楚、可执行的交接提醒。

## 解决什么

一句话：**当 Codex 额度失败时，把一次“继续”变成两件小而可验收的文件：`PROGRESS.md` 和 `CONTINUE.md`。**

```text
入口 A：DSH codex_ask/codex_poll → status failed CODEX_QUOTA_EXCEEDED
           │  (Host 的 tools/post-execute 追加交接提醒)
入口 B：独立 Codex Desktop → PostModelRequest Hook → 本机文件 spool
           │  (只写 session/turn/cwd/resetAt/transcript_path，不写提示词内容)
           ▼
DSH 生成/更新 .codex-handoff/PROGRESS.md + CONTINUE.md（工作区安全校验）
           │  三件套通过 v1.0.0 合同（新鲜、结构、证据引用、字节哈希）
           ├─ 手动模式（默认）：用户检查 → 同工作区新 Codex 线程/窗口
           │                        → 交 CONTINUE.md
           └─ 自动模式（卡片开关显式授权）：等待 resetAt+1 分钟
               （无 resetAt 则失败后 5 小时 01 分钟，18,060,000 ms）
               → 唤醒已授权的 DSH 会话 → codex_ask(new_thread:true)
               → 同工作区的新 Codex 线程 → 再次失败时重复此循环
```

quota 监听层和文件桥本身不改写 Codex 线程；它们只在现有 DSH 会话中追加提醒，或为独立 Codex 入口创建/唤醒一个 DSH 交接写入会话，由 DSH 的模型根据转录证据写文件。**任何定时器都必须等交接文件门控通过才创建。** 自动模式按 DSH 会话在内存中授权，还与当前 DSH workspace 绑定；关闭或重载 DSH/插件会回到手动并清除计时器。

### 边界与不做什么

- **quota 监听层**不调用模型、不消耗令牌额度、不记录或修改 Codex 账号，不联网、不读登录凭据，不读取聊天全文，也不保存提示词/回答。**Codex Hook 桥**只接收元数据和转录路径，通过 DSH 服务唤醒一个交接写入会话；实际由 DSH 模型读转录并写 `PROGRESS.md` / `CONTINUE.md`，本插件不编造进度。DSH 不在时事件留在本地 spool，待 DSH 启动再处理。
- **内置 Advisor** 是正常调用 Codex 的 `codex_*` 工具实现，拥有它原本的线程记录/会话摘要（在 `~/.dsh/codex-advisor`）、文件活动观察与 UI。它只在普通工具调用和你显式授权的到期续跑时调用 Codex；不自动重试失败调用、不切换模型，也不会在额度失败当下发送。
- 自动模式必须有三件套通过新窗口交接合同 v1.0.0 才启动等待；有 resetAt 时到 resetAt + 1 分钟唤醒（否则回退失败观测后 5 小时 01 分钟），每次唤醒只让 DSH 发起一个新线程的 `codex_ask`。下一次额度失败重新生成文件后才进入下一轮，不会在原线程上自动重试。它不绕过限额、不更换账户、不切换代理。

## 下载包里的 Advisor：来自哪个仓库？

**v1.5.0 的 quota 下载包直接包含 `chunbo824-tech/dsh-codex-advisor` fork v0.15.0 的运行时**，不是另装一个依赖，也不是原作者的公开版本。源头提交为 [`9b800f6`](https://github.com/chunbo824-tech/dsh-codex-advisor/commit/9b800f6b54ffb9e148c3bb0271435199c5837214)。包内 `vendor/dsh-codex-advisor/` 保存该 fork 的 Host 实现；根目录 `client.js` 是同一版本的界面代码，只把 DSH Client 模块 id 改为 `dsh-codex-quota-handoff`（DSH 要求注册 id 等于所属包名）。来源与同步方式见 [vendor 说明](vendor/dsh-codex-advisor/PROVENANCE.md)。

| 仓库 / 版本 | 与下载包的关系 |
|---|---|
| **原作者上游** [Awenforever/dsh-codex-advisor](https://github.com/Awenforever/dsh-codex-advisor)，公开 tag `v0.11.17`（`b67fa1a`）与 main `4a46f0a` | **不在包内**。它没有 per-call `cwd`、`allowedCwdRoots`，也没有自动续跑开关；这里提到它只为说明作者归属和 fork 的来源。 |
| **我们维护并打包的 fork** [chunbo824-tech/dsh-codex-advisor](https://github.com/chunbo824-tech/dsh-codex-advisor)，v0.15.0 / `9b800f6` | **就是 v1.5.0 包内的 Advisor**：保留上游全部功能，增加 per-call `cwd`、`allowedCwdRoots`、`new_thread` 换目录约束、模型回退，以及卡片下端的自动模式开关。设计见 [fork 补丁说明](https://github.com/chunbo824-tech/dsh-codex-advisor/blob/main/docs/LOCAL-PATCHES.md)。 |
| **本插件仓库** [chunbo824-tech/dsh-codex-quota-handoff](https://github.com/chunbo824-tech/dsh-codex-quota-handoff) | 拥有并分发这个**合一包**：quota 提醒器 + 上述 fork 的副本。不是前两个 Advisor 仓库的官方发布。 |

因此，本仓库 v1.5.0 的工作区安全说明只针对**包内的 fork v0.15.0**；不要把它套到另装的上游 v0.11.17 上。若你以前单独装过 `dsh-codex-advisor`（或 quota v1.1.0），请先禁用旧的 `dsh-codex-advisor`，再启用这个合一包，避免重复注册 `codex_*` 工具与卡片。

## 安装

**要求**：DSH Desktop 0.3.0-rc.4（本版本验证）、Node.js 22+。v1.5.0 包已内置 Advisor 工具、Host、Client 与自动续跑实现，**不需要另外安装 `dsh-codex-advisor`**，除 Node 内置模块外没有第三方运行时依赖。包内的 per-call `cwd` / `allowedCwdRoots` 方案适用于 v0.15.0 fork。

1. 把仓库克隆到任意本地目录（或下载 GitHub Release 里的源码压缩包并解压）。
2. **如曾单独装过 `dsh-codex-advisor`，先在插件管理里禁用/移除它。** 否则合一包和旧 Advisor 会同时注册 `codex_*` 工具和 UI。
3. 打开 DSH Desktop 的 **插件（Plugins）→ 添加插件（Add plugin）**，选择这个目录（`package.json` 所在目录），并保持 **Codex quota handoff / Codex 额度断点交接**启用。
4. 打开一个新 DSH 会话，应看到内置的 **Codex Advisor** 卡片/工具；对 DSH 说：“调用 `quota_handoff_status` 看一下。” 当前版本应为 `1.5.0`。如果工具或卡片还没出现，重启 DSH 后再试。
5. **首次配置 Codex Hook（人工授权）：** 让 DSH 调用 `quota_handoff_setup`（`action: "status"`）。自动改写 Hook 默认禁用；如要用工具安装，必须由你在 DSH 配置界面把该插件的 `allowHookSetup` 设为 `true`（并在对话中明确同意 `userApproved:true`）。模型自行传 `userApproved` 不算授权。工具只按 handler 删除自己的命令，保留同组其他 handler。Codex 自身的 Hook 信任仍需在 Hooks 界面确认；也可按 `manualCodexHookGuide()` 手动配置。拒绝时不安装、不启动自动模式。

你也可以用 DSH 的插件管理接口安装本地 bundle；无需编辑全局 `cordis.patch.yml`。

## 怎么用：普通人版

**平时照常让 DSH 通过 `codex_ask` 使用 Codex，不用记得任何命令。**

真正触发时：

**入口 A（DSH 启动 Codex）**：Codex 的 5 小时/账户用量耗尽，`codex_ask` 或 `codex_poll` 返回 `CODEX_QUOTA_EXCEEDED`。窗口外的 DSH 会在工具结果最后看到一段 `[codex-quota-handoff] QUOTA EXHAUSTED — MANUAL HANDOFF REQUIRED`；延迟 `idle + last_failure` 只在与本会话 running turn 关联时算，旧错误不重复提醒。

**入口 B（用户直接开 Codex 窗口）**：已安装并信任的 Codex `PostModelRequest` Hook 在 `status:failed` 且错误含额度关键词时，只把 `session_id/turn_id/cwd/model/observed_at/reset_at/transcript_path` 写进本机 spool。DSH 文件桥读到后创建一个 DSH 交接写入会话，要求它读该 transcript 并在同一 cwd 写合同三件套并通过 `quota_handoff_validate`；不发送 prompt/transcript 原文到桥，也不创建新的 Codex 线程作为这一步。

1. 无论入口 A/B，交接写入阶段的 DSH 应先用 `quota_handoff_template` 取当前 incident 的合同模板，再在真实项目目录写三件套，并用 `quota_handoff_validate` 验证到 `ok:true`：
   - `.codex-handoff/PROGRESS.md`：目标与约束、**实际已完成且带证据**的事、改过哪些文件、运行过哪些命令/测试及结果、未验证项、阻塞、下一步。
   - `.codex-handoff/CONTINUE.md`：一份能单独交给新 Codex 窗口的继续任务说明；包含真实项目绝对路径、`PROGRESS.md` 指针、未授权范围和精确下一步。
   - `.codex-handoff/MANIFEST.json`：绑定 incident、项目目标/约束、权威输入与 SHA-256、阶段、任务状态、证据、下一步以及两份正文的 bytes/SHA-256。完整字段见 [HANDOFF-CONTRACT.md](docs/HANDOFF-CONTRACT.md)。
2. DSH 应把三个文件的绝对路径和 validator 结果告诉你。**手动模式（默认）**下，它会说明“尚未发送”；`ok:false` 或未验证不能称为合格交接。
3. 手动模式：你检查三件套（删去任何密钥/私人信息），**新开一个同工作区的 Codex 线程/窗口**，把 `CONTINUE.md` 的内容交给它。不要复用已经额度耗尽或绑定错目录的旧线程。新窗口先读 `MANIFEST.json` / `PROGRESS.md`，再按需查看关键代码/差异；旧详细日志留作按需证据，不往新上下文里灌。

### 可选自动模式：文件门控 + reset 等待 + 新线程

**Codex Advisor** 卡片下端有一个开关，右侧文字随开关切换为 **手动模式**（关闭，默认）或 **自动模式**（开启）。它是当前 DSH 会话的内存授权：只有你点击才会开启；关闭/重载 DSH 或插件会回到手动模式并清空所有计时。自动授权还记录该 DSH 会话的工作区，外部 Codex Hook 的失败只匹配同工作区的已授权 DSH 会话。

开启后，开关下方用**红色字体**显示：

> **自动发送期间请勿关闭 Codex 或 DSH，不要关闭或切换代理。**

1. **额度失败只登记，不立即计时。** 入口 A 的 `codex_ask`/`codex_poll` 失败或入口 B 的 Hook 事件，都把一个 `waiting_handoff` 失败登记到已授权的 DSH 会话。重复观测不重复登记；DSH 路径与 Hook 路径的同一失败在授权会话已等待时去重。
2. **必须先有合同合格的三件套。** 名为 `autoHandoffDir`（与 quota 的 `handoffDir` 同步，默认 `.codex-handoff`）的目录下，`PROGRESS.md`、`CONTINUE.md`、`MANIFEST.json` 必须都是**失败时刻之后新写入**的非空普通文件、不能是符号链接、解析后留在工作区，并通过 `validateHandoffBundle`：incident 绑定、项目/阶段/任务/证据、权威输入哈希、必需标题、跨文件一致、正文和清单哈希等。Advisor 每 2 秒检查；仅两份文件、模板占位符、旧哈希或空壳结构永远不创建等待计时器；卡片显示当前 `E_*` 主错误。旧文件不能通过。
3. **等待到额度恢复。** 合同通过门控后，优先等待 `resetAt + 1 分钟`（resetAt 来自结构化的 quota/失败记录；`resetAt` 已过去则立即到点）；若没有 resetAt，回退到观测到失败后 **5 小时 01 分钟 = 18,060,000 毫秒**。重复轮询/重复 Hook 不移动已排定的时间。
4. **到点启动新线程。** Advisor 通过 DSH `sessionController` 唤醒该已授权的 DSH 会话，注入一条带 `CONTINUE.md` 内容的续跑指令，让 DSH 调用一次 `codex_ask({new_thread:true, ...})`；不传显式 cwd，沿用与交接文件相同的 DSH 当前工作区。**旧额度耗尽线程不会复用**，`codex_ask` 也没有被 Advisor 在原线程上静默调用。
5. **如此反复。** 新线程运行中再次额度失败时，DSH 监听或 Hook 会重新登记失败 → DSH 再次用新 incident 写/更新三件套 → 合同通过 → 等下一个 reset → 新线程。正常完成（`markSuccess`）会清除待发计时并回到 armed。关闭开关或手动成功会取消未触发的计时。
6. **失败可见、不循环。** 唤醒 DSH 的调用失败、文件丢失、工作区不合法或 DSH 没有回应，会显示 `自动发送失败`，不会自动重复。可以关闭再打开开关显式重新授权；文件验证通过且到点后才会再尝试。等待期间 Advisor 不回收其 Codex app-server。自动模式每次只启动一个续跑，不重试旧调用、不切换模型/账户/代理。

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
- **当前会话**最近一次已成功追加提醒的 Codex 额度失败（工具、重置时间、短 ID、工作区检查码），以及仍在等待的回合 ID；
- `automaticSend: false`：仅表示**这个 quota 监听器的诊断路径**不会发送。内置 Advisor 的自动模式是独立、需在卡片开关上按会话授权的；`quota_handoff_status` 不报告它。

诊断状态按 DSH 会话隔离，不会把会话 A 的失败显示给会话 B；只有在提醒真的追加进工具结果后才记录为该会话的 `lastIncident`。插件重启后这份内存诊断信息清空，不会重新提醒旧事件。它只证明“识别到并追加了提醒”，**不证明 DSH 已写文件或新窗口已接上**。

## 工作区：不要相信“默认就在项目里”

这是本架构特意加固的一点，因为它在真实集成里确实踩过。

### 两种不同的失败

1. **默认/回退目录错了。** 调用 `codex_ask` 没传 `cwd`，以为“默认就是 DSH 会话目录/当前项目”。`dsh-codex-advisor` 的解析会先向 DSH 的 workingDirectory 服务取值，取不到可用值时会回退到配置的 cwd 或 Host 的 `process.cwd()`。会话工作目录可能本身被设成了 DSH profile，或默认链回退到 profile 根目录（如 `C:\Users\<you>\.dsh\profiles\desktop`）。现有运行记录只看到了**最终线程 cwd 确实是 profile**，未记录 resolver 的中间值，所以不能断言是哪一步回退；但无论哪一步，都不是 Codex 编造的目录。`codex_status` 显示的实际 cwd 也是那里。**这不是上游或 fork 特有的 bug，而是工作区绑定/默认配置的结果。**
2. **项目不在允许目录里。** 仅在使用我们 fork 的 per-call `cwd` 功能时：显式传真实项目路径，`dsh-codex-advisor` 会检查 `allowedCwdRoots`；不在里面就报 `CODEX_CWD_NOT_ALLOWED`。上游公开 v0.11.17 没有这个参数/配置，它直接采用 DSH 会话目录（或回退值）。两种情况都不是 Codex “读不到”或“幻觉”。

所以 Codex 说“我只能访问当前目录、读不到你的项目”时，它可能完全正确。错的是上层默认和配置。**修复不能靠对模型说“请相信这个路径”，必须改工作目录绑定和允许范围。**

### 本插件做了什么

- 只从当前 `exec.agent` 对应的 DSH `workingDirectory.ensure` 取工作区；**没有任何 `process.cwd()` 用来选交接目录**。
- 会做 `realpath` 与包含检查；不仅检查工作区根目录，还会沿手头已有路径组件检查 **目录联接/符号链接**：已有 `.codex-handoff`、`PROGRESS.md` 或 `CONTINUE.md` 只要解析到工作区外（或成为悬空链接），判为 `HANDOFF_PATH_UNSAFE`，不给路径。最终写入工具仍应使用自己的安全写与链接检查，插件没有写文件能力，不能替代它。
- 若解析到 `$DSH_HOME`（默认 `~/.dsh`）里面，判为 `DSH_HOME_WORKSPACE`，提醒变成 `WORKSPACE CHECK FAILED`，**不给出任何会让人误写进 profile 的 `.codex-handoff` 路径**。
- 如果工作区解析不到、或你在配置里设了 `workspaceRoots` 白名单而工作区不在里面，同样只报告问题、不猜路径。
- 提醒要求 `CONTINUE.md` 第一行就写真实项目的绝对路径；新窗口必须绑定该工作区。提醒会区分两种 Advisor：fork 可用显式 cwd/allowedCwdRoots；公开上游 v0.11.17 没有 per-call cwd，只能修 DSH 会话目录或配置回退并新开线程。旧线程 cwd 错了，不应复用。

### 内置 fork v0.15.0 的工作区配置

1. 让 DSH 会话的工作目录是真实项目根目录（不是 DSH 安装/配置目录）。
2. 在本包嵌套的 `advisor.allowedCwdRoots` 中只加入所需项目根目录，不要加整个磁盘或 DSH profile。
3. 调 `codex_ask(new_thread=true)` 时**显式传 `cwd: "<真实项目绝对路径>"`**；不要依赖省略 cwd。
4. 用 `codex_status` 核对线程实际 `cwd`。若和项目不一致：停止派任务，用新的线程和正确的 `cwd`，别让 Codex 自己去“找项目”。
5. 出现 `CODEX_CWD_NOT_ALLOWED` 时，不要重试轰炸或更换成更宽的权限；让用户确认并补最小允许根目录。

以上是**包内 fork v0.15.0** 的用法。原作者上游公开 v0.11.17 的接口不同（没有 `cwd` / `allowedCwdRoots`，也没有自动模式）；它不在这个一体化包里。只有当你另外安装该上游版本时，才应按它自己的文档使用，而不要照抄这里。

## 配置（可不改）

默认值已写入 bundle：

```yaml
- id: codex-quota-handoff
  config:
    enabled: true
    handoffDir: .codex-handoff
    workspaceRoots: []
    advisor:
      enabled: true
      allowedCwdRoots:
        - D:\path\to\your-project
```

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 整个合一包的开关。关掉后不监听、不注册诊断工具，也不启动内置 Advisor。 |
| `handoffDir` | `.codex-handoff` | 相对当前 DSH 会话工作区的目录；绝不能是绝对路径或 `..` 越界。 |
| `workspaceRoots` | `[]` | 可选绝对父目录列表。非空时，只有其中的工作区才能得到交接路径；这是本插件的额外范围限制，不替代 fork 的 `allowedCwdRoots`（上游无该配置）。 |
| `advisor` | `{}`（即启用内置 Advisor 默认配置） | 嵌套的内置 fork v0.15.0 配置对象，沿用它的 `allowedCwdRoots`、`model`、`sandbox`、`idleRecycleMs` 等字段。传 `advisor: false` 只关闭内置 Advisor（quota 监听仍启用），一般不需要。**自动模式的开关状态不在这里；它只能在卡片上按 DSH 会话临时授权。** |

如果要覆盖配置，保留你需要的全部字段；DSH 的 patch 覆盖会替换整个 `config`（包括嵌套 `advisor`）。修改配置不是开启自动模式，也不会持久保存自动授权。

## 兼容性、限制、验证

- 编写和测试针对 DSH `0.3.0-rc.4` Host 契约；`engines.dsh` 写为 `^0.3.0-rc.4`，Node 22+。
- 本地安装验证：`plugin_manager` 返回 `application: applied` 后，实际 `quota_handoff_status` 能通过 DSH `workingDirectory` 服务返回正确项目路径和两个交接路径，`automaticSend: false`。
- 结果格式兼容：`codex_ask` / `codex_poll` 的 `CODEX_QUOTA_EXCEEDED` 结构来自 `dsh-codex-advisor`。**v1.5.0 包直接内置了 fork v0.15.0 的 Host/Client 实现**（见 [vendor 说明](vendor/dsh-codex-advisor/PROVENANCE.md)）；同时检查了上游 v0.11.17 源码持有相同的基本失败结构，但上游没有 fork 的 `cwd` 与自动续跑功能。
- **只对经由这个 DSH Host 的 `codex_ask` / `codex_poll` 可见的失败触发。** 直接另开 Codex Desktop 用的会话、或 DSH Host 在工具结果返回前已崩溃，本插件不会知道。
- 它是在同一结果后面追加文字的提醒，不是硬性权限拦截；DSH 是否完全照做仍需用户看文件。quota 监听层不会自动处理新账户、新限额或重置后的续跑；可选的自动续跑由内置 Advisor 在用户显式打开开关后只发一次（见上文边界）。
- 不保证上游或 fork 未来版本的错误码/结果字段永远不变；升级 `dsh-codex-advisor` 后应跑测试并观察 `quota_handoff_status`。本版特别修正了“延迟轮询先 idle、only last_failure 保留额度错误”的关联：使用本会话看到过 running 回合的内存记录（一次有效，绝不把历史失败当新中断，也不是跨重启持久化）。
- 本仓库的 `npm test` 用 Node 内置测试框架和临时假目录验证，不触网、不调用 Codex、不测量/消耗 Codex 额度；内置 Advisor 的自动续跑测试也不调用真实 Codex。发布前完整测试与 `npm pack` 结果记录在 release notes 中。v1.5.0 发布验证**没有调用真实 Codex 触发额度耗尽或等待 5 小时**（验证环境为防网络/IP风险关闭了 Codex）；真实额度失败/恢复的端到端路径未验证。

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
- **[Awenforever/dsh-codex-advisor](https://github.com/Awenforever/dsh-codex-advisor)**（原作者，MIT）：它提供了持久 Codex 会话、`codex_ask` / `codex_poll`、`CODEX_QUOTA_EXCEEDED` 结构化失败与配额字段，让 DSH 会话可以复用本机 Codex 登录而无需额外 API key。这个 quota 项目不是它的官方扩展，包内 Advisor 副本的原始版权归原作者 Awenforever。
- **[chunbo824-tech/dsh-codex-advisor](https://github.com/chunbo824-tech/dsh-codex-advisor)**（基于上述 MIT 项目的 fork，v0.15.0 / main `9b800f6`）：本包 `vendor/` 和根 `client.js` 直接复制自这个 fork。它新增 per-call `cwd`、`allowedCwdRoots` 等补丁，以及卡片下端的自动续跑模式；本插件的“显式 cwd / 目录白名单 / `CODEX_CWD_NOT_ALLOWED`”说明仅适用于这个 fork。再次感谢原作者与维护者，Upstream attribution 完整保留。
- 用户分享的讨论提供了“不要重放旧长上下文、用新窗口 + 小而确定的恢复文件、避免自动重试/乒乓、区分未完成与失败”的设计动机；其中 AI 生成的外部项目与数字未经独立核实，本插件没有依赖它们。

许可证：[MIT](LICENSE)。欢迎 issue / PR，尤其欢迎来自不同 DSH 版本、不同操作系统的失败场景与测试夹具。
