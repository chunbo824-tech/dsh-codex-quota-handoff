# dsh-codex-quota-handoff

**给 Codex 的 5 小时额度做断点交接，并可在你授权后自动续跑。**

当 DSH 通过 Codex 调用的任务因额度耗尽停住时，这个 DSH 插件会在同一个工具结果里提醒 DSH：先把真实工程进度落盘，再写一份供**新 Codex 窗口**使用的继续任务说明。默认是**手动模式**，由你过目后亲手转交；你也可以在 **Codex Advisor 卡片下端的开关**显式授权本会话进入**自动模式**：额度失败被识别后 **5 小时 01 分钟**，内置的 Advisor 会自动把交接指令发回同一 Codex 线程。

**v1.2.0 起下载包直接包含**我们维护的 `chunbo824-tech/dsh-codex-advisor` fork（工具、侧栏卡片、Codex 轨迹与自动续跑实现），不需要另装 Advisor。quota 监听层本身仍是本地、事件驱动的被动监听器：不接账号、不重试、不绕过限额。只有内置 Advisor 的 `codex_*` 工具（或你明确开启的自动模式）会使用你已有的 Codex 登录走官方 app-server；不会切换代理，也不会绕过额度。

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
DSH 的 codex_ask / codex_poll
          │
          ▼
内置 dsh-codex-advisor fork 返回 status: failed, code: CODEX_QUOTA_EXCEEDED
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
   - 把两个路径告诉你；手动模式下说明“尚未发送”
          │
          ├─ 手动模式（默认）：你检查文件 → 新开 Codex 窗口 → 把 CONTINUE.md 交给它
          └─ 自动模式（你在卡片下端开关授权）：5 小时 01 分钟后
             内置 Advisor 发回同一 Codex 线程（优先附上 CONTINUE.md）
```

quota 监听层**只做监听与提醒**，不会自动写进度，因为真正知道做完了什么、证据在哪里的是当时那个 DSH 会话。它本身没有任何发送动作；**自动模式只存在于内置的 Advisor 中，且只有用户点击开关明确授权且本 DSH 进程仍存活时才生效**。手动模式始终是默认。

### 边界与不做什么

- **quota 监听层**不调用模型、不消耗令牌额度、不记录或修改 Codex 账号，不联网、不读登录凭据，不读取聊天全文，也不保存提示词/回答。它不替 DSH 编造进度或写 `PROGRESS.md` / `CONTINUE.md`，不是独立守护进程：DSH 不在时没有事件可听。
- **内置 Advisor** 是正常调用 Codex 的 `codex_*` 工具实现，拥有它原本的线程记录/会话摘要（在 `~/.dsh/codex-advisor`）、文件活动观察与 UI。它只在普通工具调用和你显式授权的到期续跑时调用 Codex；不自动重试失败调用、不切换模型，也不会在额度失败当下发送。
- 自动模式只会在失败观测后 5 小时 01 分钟尝试一次；失败不循环重试。手动模式下不会自动发送。它不绕过限额、不更换账户、不切换代理。

## 下载包里的 Advisor：来自哪个仓库？

**v1.2.0 的 quota 下载包直接包含 `chunbo824-tech/dsh-codex-advisor` fork v0.12.0 的运行时**，不是另装一个依赖，也不是原作者的公开版本。源头提交为 [`09f907a`](https://github.com/chunbo824-tech/dsh-codex-advisor/commit/09f907a118f177172b1428c039d23be13d8f11d8)。包内 `vendor/dsh-codex-advisor/` 保存该 fork 的 Host 实现；根目录 `client.js` 是同一版本的界面代码，只把 DSH Client 模块 id 改为 `dsh-codex-quota-handoff`（DSH 要求注册 id 等于所属包名）。来源与同步方式见 [vendor 说明](vendor/dsh-codex-advisor/PROVENANCE.md)。

| 仓库 / 版本 | 与下载包的关系 |
|---|---|
| **原作者上游** [Awenforever/dsh-codex-advisor](https://github.com/Awenforever/dsh-codex-advisor)，公开 tag `v0.11.17`（`b67fa1a`）与 main `4a46f0a` | **不在包内**。它没有 per-call `cwd`、`allowedCwdRoots`，也没有自动续跑开关；这里提到它只为说明作者归属和 fork 的来源。 |
| **我们维护并打包的 fork** [chunbo824-tech/dsh-codex-advisor](https://github.com/chunbo824-tech/dsh-codex-advisor)，v0.12.0 / `09f907a` | **就是 v1.2.0 包内的 Advisor**：保留上游全部功能，增加 per-call `cwd`、`allowedCwdRoots`、`new_thread` 换目录约束、模型回退，以及卡片下端的自动模式开关。设计见 [fork 补丁说明](https://github.com/chunbo824-tech/dsh-codex-advisor/blob/main/docs/LOCAL-PATCHES.md)。 |
| **本插件仓库** [chunbo824-tech/dsh-codex-quota-handoff](https://github.com/chunbo824-tech/dsh-codex-quota-handoff) | 拥有并分发这个**合一包**：quota 提醒器 + 上述 fork 的副本。不是前两个 Advisor 仓库的官方发布。 |

因此，本仓库 v1.2.0 的工作区安全说明只针对**包内的 fork v0.12.0**；不要把它套到另装的上游 v0.11.17 上。若你以前单独装过 `dsh-codex-advisor`（或 quota v1.1.0），请先禁用旧的 `dsh-codex-advisor`，再启用这个合一包，避免重复注册 `codex_*` 工具与卡片。

## 安装

**要求**：DSH Desktop 0.3.0-rc.4（本版本验证）、Node.js 22+。v1.2.0 包已内置 Advisor 工具、Host、Client 与自动续跑实现，**不需要另外安装 `dsh-codex-advisor`**，除 Node 内置模块外没有第三方运行时依赖。包内的 per-call `cwd` / `allowedCwdRoots` 方案适用于 v0.12.0 fork。

1. 把仓库克隆到任意本地目录（或下载 GitHub Release 里的源码压缩包并解压）。
2. **如曾单独装过 `dsh-codex-advisor`，先在插件管理里禁用/移除它。** 否则合一包和旧 Advisor 会同时注册 `codex_*` 工具和 UI。
3. 打开 DSH Desktop 的 **插件（Plugins）→ 添加插件（Add plugin）**，选择这个目录（`package.json` 所在目录），并保持 **Codex quota handoff / Codex 额度断点交接**启用。
4. 打开一个新 DSH 会话，应看到内置的 **Codex Advisor** 卡片/工具；对 DSH 说：“调用 `quota_handoff_status` 看一下。” 当前版本应为 `1.2.0`。如果工具或卡片还没出现，重启 DSH 后再试。

你也可以用 DSH 的插件管理接口安装本地 bundle；无需编辑全局 `cordis.patch.yml`。

## 怎么用：普通人版

**平时照常让 DSH 通过 `codex_ask` 使用 Codex，不用记得任何命令。**

真正触发时：

1. Codex 的 5 小时/账户用量耗尽，`codex_ask` 或 `codex_poll` 返回 `CODEX_QUOTA_EXCEEDED`。如果 `codex_ask` 先返回 `running`、稍后 `codex_poll` 才拿到结果，**延迟轮询返回 `status: idle` 且 `last_failure` 是额度错误**也会被识别——只限与本会话先前观察到的运行中 turn 关联的那一次；旧的、重复查询的历史错误不会重复提醒。
2. 不用你操作。DSH 会在它的工具结果最后看到一段 `[codex-quota-handoff] QUOTA EXHAUSTED — MANUAL HANDOFF REQUIRED`。
3. DSH 应按照提醒，在真实项目目录写两个文件：
   - `.codex-handoff/PROGRESS.md`：目标与约束、**实际已完成且带证据**的事、改过哪些文件、运行过哪些命令/测试及结果、未验证项、阻塞、下一步。
   - `.codex-handoff/CONTINUE.md`：一份 600 字左右、能单独交给新 Codex 窗口的继续任务说明；开头是真实项目绝对路径和“只在这里工作”。
4. DSH 应把两个文件的绝对路径告诉你。**手动模式（默认）**下，它会说明“尚未发送”；**自动模式**下，它会说明已授权的定时续跑等待中，不能声称已经发送。
5. 手动模式：你检查这两个文件（删去任何密钥/私人信息），**新开一个 Codex 窗口**，把 `CONTINUE.md` 的内容交给它，并把工作目录设为 `PROGRESS.md` 所在的项目。不要让它在旧的超长窗口里“继续”，也不要沿用绑定错目录的旧线程。
6. 新窗口先读小进度文件，再按需查看关键代码/差异。旧的详细日志留作按需证据，不往新上下文里灌。

### 可选自动模式：由卡片下端的开关授权

**Codex Advisor** 卡片下端有一个开关，右侧文字随开关切换为 **手动模式**（关闭，默认）或 **自动模式**（开启）。当前标签页没有打开的 DSH 会话时不会显示这个开关。只有你在该会话里点击开关，才会把它设为自动模式；这不是配置文件里的默认值，也不是 DSH 自己授予的权限。

开启后，开关下方用**红色字体**显示：

> **自动发送期间请勿关闭 Codex 或 DSH，不要关闭或切换代理。**

工作方式：

- 自动模式下，`codex_ask` / `codex_poll` 的额度失败（包括延迟 `idle + last_failure` 形态）会为该 DSH 会话安排一次定时发送，时刻是**观测到失败时起 5 小时 01 分钟（18,060,000 毫秒）后**。重复 poll 同一个失败不会重复计时；一份失败只计时一次。
- 到点后，内置 Advisor 向**该 DSH 会话绑定的同一个 Codex 线程与同一工作区**发送一条续跑指令。线程 cwd 下若有常规、非符号链接的 `.codex-handoff/CONTINUE.md`（≤48,000 字节），就把内容附在指令中；否则发送通用的“从断点继续，先读 `.codex-handoff/PROGRESS.md`（若存在）”提示。它不会新开 Codex 窗口。
- 自动模式是每 DSH 会话的内存授权。**关闭、重载 DSH 或重载插件都会取消计时并回到手动模式**，不会在下次启动补发旧任务；所以等待期间请保持 DSH、Codex 连接和你当前选择的代理不变。等待期间 Advisor 不会因为闲置回收其 Codex app-server 进程。
- 自动发送**只尝试一次**。代理/网络失败、额度仍不足、工作区不安全等会变成 `自动发送失败`（卡片上会显示原因），不会自动循环重试。你可以关闭再打开开关显式重新授权；已经过了预定时间时会在下一次开关授权后立即尝试。
- 切换回手动模式可取消仍在等待的定时器。手动模式下一次正常完成的 Codex 轮次也会取代待发任务。开启后即使本次发送成功，开关仍保持自动模式，之后新的额度失败会再次计时。
- 文件都没成功生成也可以到点发送通用续跑提示，但那样恢复上下文的质量会差很多；请先检查 `PROGRESS.md` / `CONTINUE.md`，特别是删除密钥等敏感信息。自动模式只发送 5 小时内当前会话的那一份交接，不扫描别的项目或会话。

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

### 内置 fork v0.12.0 的工作区配置

1. 让 DSH 会话的工作目录是真实项目根目录（不是 DSH 安装/配置目录）。
2. 在本包嵌套的 `advisor.allowedCwdRoots` 中只加入所需项目根目录，不要加整个磁盘或 DSH profile。
3. 调 `codex_ask(new_thread=true)` 时**显式传 `cwd: "<真实项目绝对路径>"`**；不要依赖省略 cwd。
4. 用 `codex_status` 核对线程实际 `cwd`。若和项目不一致：停止派任务，用新的线程和正确的 `cwd`，别让 Codex 自己去“找项目”。
5. 出现 `CODEX_CWD_NOT_ALLOWED` 时，不要重试轰炸或更换成更宽的权限；让用户确认并补最小允许根目录。

以上是**包内 fork v0.12.0** 的用法。原作者上游公开 v0.11.17 的接口不同（没有 `cwd` / `allowedCwdRoots`，也没有自动模式）；它不在这个一体化包里。只有当你另外安装该上游版本时，才应按它自己的文档使用，而不要照抄这里。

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
| `advisor` | `{}`（即启用内置 Advisor 默认配置） | 嵌套的内置 fork v0.12.0 配置对象，沿用它的 `allowedCwdRoots`、`model`、`sandbox`、`idleRecycleMs` 等字段。传 `advisor: false` 只关闭内置 Advisor（quota 监听仍启用），一般不需要。**自动模式的开关状态不在这里；它只能在卡片上按 DSH 会话临时授权。** |

如果要覆盖配置，保留你需要的全部字段；DSH 的 patch 覆盖会替换整个 `config`（包括嵌套 `advisor`）。修改配置不是开启自动模式，也不会持久保存自动授权。

## 兼容性、限制、验证

- 编写和测试针对 DSH `0.3.0-rc.4` Host 契约；`engines.dsh` 写为 `^0.3.0-rc.4`，Node 22+。
- 本地安装验证：`plugin_manager` 返回 `application: applied` 后，实际 `quota_handoff_status` 能通过 DSH `workingDirectory` 服务返回正确项目路径和两个交接路径，`automaticSend: false`。
- 结果格式兼容：`codex_ask` / `codex_poll` 的 `CODEX_QUOTA_EXCEEDED` 结构来自 `dsh-codex-advisor`。**v1.2.0 包直接内置了 fork v0.12.0 的 Host/Client 实现**（源提交 `09f907a`，见 [vendor 说明](vendor/dsh-codex-advisor/PROVENANCE.md)）；同时检查了上游 v0.11.17 源码持有相同的基本失败结构，但上游没有 fork 的 `cwd` 与自动续跑功能。
- **只对经由这个 DSH Host 的 `codex_ask` / `codex_poll` 可见的失败触发。** 直接另开 Codex Desktop 用的会话、或 DSH Host 在工具结果返回前已崩溃，本插件不会知道。
- 它是在同一结果后面追加文字的提醒，不是硬性权限拦截；DSH 是否完全照做仍需用户看文件。quota 监听层不会自动处理新账户、新限额或重置后的续跑；可选的自动续跑由内置 Advisor 在用户显式打开开关后只发一次（见上文边界）。
- 不保证上游或 fork 未来版本的错误码/结果字段永远不变；升级 `dsh-codex-advisor` 后应跑测试并观察 `quota_handoff_status`。本版特别修正了“延迟轮询先 idle、only last_failure 保留额度错误”的关联：使用本会话看到过 running 回合的内存记录（一次有效，绝不把历史失败当新中断，也不是跨重启持久化）。
- 本仓库的 `npm test` 用 Node 内置测试框架和临时假目录验证，不触网、不调用 Codex、不测量/消耗 Codex 额度；内置 Advisor 的自动续跑测试也不调用真实 Codex。发布前完整测试与 `npm pack` 结果记录在 release notes 中。v1.2.0 发布验证**没有调用真实 Codex 触发额度耗尽或等待 5 小时**（验证环境为防网络/IP风险关闭了 Codex）；真实额度失败/恢复的端到端路径未验证。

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
- **[chunbo824-tech/dsh-codex-advisor](https://github.com/chunbo824-tech/dsh-codex-advisor)**（基于上述 MIT 项目的 fork，v0.12.0 / main `09f907a`）：本包 `vendor/` 和根 `client.js` 直接复制自这个 fork。它新增 per-call `cwd`、`allowedCwdRoots` 等补丁，以及卡片下端的自动续跑模式；本插件的“显式 cwd / 目录白名单 / `CODEX_CWD_NOT_ALLOWED`”说明仅适用于这个 fork。再次感谢原作者与维护者，Upstream attribution 完整保留。
- 用户分享的讨论提供了“不要重放旧长上下文、用新窗口 + 小而确定的恢复文件、避免自动重试/乒乓、区分未完成与失败”的设计动机；其中 AI 生成的外部项目与数字未经独立核实，本插件没有依赖它们。

许可证：[MIT](LICENSE)。欢迎 issue / PR，尤其欢迎来自不同 DSH 版本、不同操作系统的失败场景与测试夹具。
