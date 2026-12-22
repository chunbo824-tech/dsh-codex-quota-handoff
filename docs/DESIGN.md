# 设计说明：Codex 额度断点交接 + 内置 Advisor 的可选自动续跑

## 1. 目标与边界

默认目标是手动交接；**v1.3.0** 另外提供了必须由用户在卡片开关显式授权、按 DSH 会话生效的文件门控自动续跑。手动模式仍是默认：

1. DSH 侧能及时看见这次额度失败；
2. DSH 被明确提醒保存工程进度；
3. DSH 为**新开的** Codex 窗口准备一份自包含的继续任务说明；
4. 手动模式下，这份说明不发送，由用户检查并转交。
5. 自动模式必须等两份新鲜交接文件写入验证后才等待 `resetAt+1分钟`（无 reset 时回退失败后5小时01分钟），到点由 DSH 在同 workspace 启动**新 Codex 线程**；旧线程不复用。

这是一个与具体业务项目无关的通用工具：不包含任何项目的任务、路径、账户、规则或领域知识。

非目标：

- 不申请、购买或绕过 Codex 配额；不切换账户、模型或供应商来规避限制。
- quota 监听层不自动恢复旧线程或自动发送 `codex_ask`。内置 Advisor 的自动模式只有用户显式授权后才在到点发送一次，不循环。
- v1.3.0 不把 `dsh-codex-advisor` 当作外部依赖：它直接内置 `chunbo824-tech/dsh-codex-advisor` v0.13.0 的运行时（vendor + 根 client）。原作者归属和 MIT 许可保留。
- quota 监听层不在后台常驻另一个模型或轮询 Codex、不消耗模型额度。包内 Advisor 只在你正常使用 `codex_*` 或明确开启自动续跑时调用 Codex。
- 不替 DSH 编造工程进度。只提醒 DSH 根据它实际掌握的证据写“已完成、未验证、下一步”。

## 2. 为什么是 DSH Host 插件，而不是独立守护进程

目标事件已经存在于 DSH Host：`dsh-codex-advisor` 的 `codex_ask` / `codex_poll` 失败结果。DSH 官方给 Host 插件提供了 `tools/post-execute` waterfall 和 `workingDirectory` 服务，因此可以：

- 在**同一个 DSH 会话、同一个工具结果**返回模型前截获它；
- 用当前 `exec.agent` 解析会话真实工作目录；
- 向该工具结果追加一段文字提醒，让 DSH 在下一步直接看到；
- 不启动第二个进程、不新建模型调用、不持久化完整聊天或日志。

因此 quota 监听层是 `index.js` 内的 DSH Host 监听脚本。v1.3.0 起同一个插件入口另外调用 vendored Advisor 的 `apply` 并带根 `client.js`；v1.3.0 再加 Codex 文件 spool 桥、交接写入会话触发和首次 Hook 配置工具。

## 3. 数据流与状态

```text
DSH session
   │
   ├─ calls codex_ask / codex_poll via dsh-codex-advisor
   │          │
   │          └─ result: { status: "failed", code: "CODEX_QUOTA_EXCEEDED", ... }
   │
   ├─ DSH tools/post-execute waterfall
   │          │
   │          └─ quota-handoff listener
   │                ├─ requires structured code (not prose keyword)
   │                ├─ reads DSH workingDirectory.ensure(exec.agent)
   │                ├─ classifies and confines workspace
   │                └─ appends one reminder text block to result.content
   │
   ├─ DSH reads the reminder in its next model step
   │          ├─ writes <workspace>/.codex-handoff/PROGRESS.md
   │          └─ writes <workspace>/.codex-handoff/CONTINUE.md
   │
   ├─ default: user reviews files and opens a NEW Codex window
   │          └─ user passes CONTINUE.md manually (nothing auto-sent)
   └─ optional auto mode (explicit per-session switch):
              quota failure observed at t → t + 5 h 01 min
              → bundled Advisor asks the SAME bound thread once
              → includes CONTINUE.md when it is a safe regular file
```

状态只存在两个地方：

- DSH 的会话日志自然包含追加了提醒的工具结果；它可被会话恢复、审计和展示。
- 插件进程内**按 DSH 会话隔离**地只留很小的 `lastIncident` 元数据供只读诊断 `quota_handoff_status` 使用（工具名、错误码、重置时间、线程/轮次 ID、工作区安全检查码）。它只在提醒真正追加进工具结果后才更新；只证明本会话识别到并追加了提醒，不证明 DSH 已写文件。另有一个仅供延迟轮询关联的内存 `pending` 回合记录（不是诊断结论）。插件**不写自己的状态文件**，重启即清空这两份内存状态；不重新注入旧提醒。

### 3.1 自动模式 v1.2.0 草案（已被 §3.2 取代）

- 卡片下端有 `role="switch"` 开关，右侧文字为 **手动模式 / 自动模式**；默认手动，无配置文件里的“默认自动”。点击开关是逐 DSH 会话的用户授权，状态只在该 Host 进程内存在，按会话隔离。**关闭/重载 DSH 或插件会取消计时并回到手动模式**，不跨重启恢复。
- 自动模式开启时，其下方以主题错误红色显示“**自动发送期间请勿关闭 Codex 或 DSH，不要关闭或切换代理。**”
- 自动模式下，Advisor 收到 `CODEX_QUOTA_EXCEEDED`（直接失败或延迟 `idle + last_failure`）后，从观测到失败的时刻起定时 **18,060,000 ms（5 小时 01 分钟）**；同一个失败/重复 poll 去重，同一会话只维护一个待发计时。开启时若已有未处理失败则用原观测时刻计算；已过期则立即尝试。切换手动取消计时；正常完成的轮次取代待发计时。
- 到期后 `autoContinue` 在该 DSH 会话绑定的同一 Codex 线程与 cwd 上调用一次 `codex_ask`。若 cwd 下 `.codex-handoff/CONTINUE.md` 是 ≤48,000 字节的常规非符号链接文件且解析后仍在 cwd 内，把文本附入续跑指令；否则发送不依赖旧上下文的保守通用续跑说明（提示先读 `.codex-handoff/PROGRESS.md` 如存在）。工作区为 DSH home、超出 `allowedCwdRoots`、目录无效等直接拒绝。消息由内置 fork 读取并发送，DSH 的 quota 监听层不执行该动作。
- 自动模式等待期间 Advisor 暂停其 app-server 的 idle recycle，并在 Host dispose 时清除计时。关闭 DSH 就失去授权和计时，所以红字警告是能力边界的一部分。
- 一次失败只自动尝试一次。网络/代理错误、额度未恢复或工作区检查失败会使状态进入 `failed` 并向卡片显示错误；不会自动循环。用户可关闭再打开开关显式重试。成功后开关保持自动模式，下一次新的额度失败重新计时。
- 设计取舍：自动发送完全在本地进程定时器内，不向系统申请开机自启或外部守护进程，不持久化“自动授权”，避免重启后在没有用户在场时补发旧任务。自动指令使用用户已授权的 Codex 登录与同一代理连接；本插件不会改写代理设置。

### 3.2 v1.4.0 双入口合同门控循环（取代 §3.1）

- **入口 B（Codex 直接窗口）**：Codex `PostModelRequest` command hook 只接受 `status:"failed"` 且 error 含 usage limit/quota 的结构化事件。Hook 脚本只把 `session_id/turn_id/cwd/model/observed_at/reset_at/transcript_path` 写成 `$DSH_HOME/codex-quota-handoff/inbox/<id>.json`，不写 prompt/转写内容，不联网。DSH 的 `ExternalCodexBridge` 轮询该目录，每个事件只处理一次，失败移到 rejected；文件桥同时回传 Hook 安装/信任状态。
- **DSH 唤醒写入**：文件桥事件经 workspace 安全校验（拒绝 DSH home、越界/白名单外），调用 Host `sessionController.create({cwd, sessionId})` 创建普通交接会话，再 `prompt({mode:"queue", content:[...]})`。该提示要求 DSH 读取 transcript 的真实证据，调用 `quota_handoff_template` 写/更新合同三件套并通过 `quota_handoff_validate`；不调用 `codex_ask`/`codex_poll`，不假装成功。新建的交接写入 session 与原始 DSH 会话分开。
- **首次部署授权**：`quota_handoff_setup` 支持 `status/install/remove`。`install` 无 `userApproved:true` 时只返回 `consentRequired:true, stopConversation:true` 与手动指引，不写磁盘；用户明确同意后复制 `hook/codex-hook.mjs` 到 `$DSH_HOME/codex-quota-handoff/` 并只合并自己的 `$CODEX_HOME/hooks.json` PostModelRequest handler（保留其他配置，备份原文件，幂等）。Codex 的 Hooks 界面审查/信任是独立步骤；DSH 只能在获授权时用电脑操作完成，拒绝则停止配置并只给指引。插件不能从磁盘确认 Codex 信任状态。
- **合同门控**：自动模式失败只登记 `waiting_handoff`。Advisor 每2秒检查 `autoHandoffDir`（由 quota 配置同步，默认 `.codex-handoff`）下的三件套：`PROGRESS.md` + `CONTINUE.md` + `MANIFEST.json`。先检查文件存在/大小/新鲜度/路径安全，再由 `validateHandoffBundle()` 做硬规范校验（incident 身份、项目/阶段/任务、权威输入 sha256、证据/下一步、标题、占位符、跨文件一致、正文及清单哈希）。见 `docs/HANDOFF-CONTRACT.md`。通过才计算 due；仅两份非空旧文件、模板或内容空洞 → `waiting_handoff` + 主错误码且零定时器。
- **reset 等待与新线程**：due 首选 `resetAt + 1分钟`，无 reset 才用失败后18,060,000ms。到点 Advisor 调 `sessionController.prompt` 唤醒原已授权 DSH 会话，让它 `codex_ask(new_thread:true)`（不显式传 cwd，使用该 DSH workspace）并给新线程附上 `CONTINUE.md` 指令；不直接发原线程。下一次额度失败仍走 DSH 监听，重新写文件后进入下一轮。正常完成清除待发计时；关闭/重载清空授权和计时；关闭再开可显式重试。
- **外部事件与自动授权匹配**：开启自动模式时从 `agents.get(sessionKey).session.header.cwd` 记录 workspace；外部 Hook 失败可 `noteExternalQuotaFailure(workspace,...)` 给同 workspace 的已授权会话登记 `waiting_handoff`。当前已有 waiting_handoff/waiting/sending 的会话跳过重复 Hook（和 DSH 自身路径的同一失败去重）。授权在内存、按会话，不跨 DSH 重启。
- **当前验证范围**：quota v1.4.0 37项、Advisor v0.14.0 90项测试通过（含旧两文件/篡改哈希拒绝、合法合同通过、自动 gate 的拒绝与放行）。v1.3 已完成活机 Hook 信任和合成事件写入；未做真实5h+新线程自动循环，且合同 validator 只能证明结构/引用/完整性，不能证明正文语义真实。

## 4. 额度失败的识别

只对同一次 Host 中由 `codex_ask` / `codex_poll` 返回的、由 `dsh-codex-advisor` 生成的结构化失败作响应：

| 条件 | 是否触发 |
|---|---|
| `result.value.code === "CODEX_QUOTA_EXCEEDED"` 且工具是 `codex_ask` / `codex_poll` | 是 |
| `result.value.status === "failed"` 且 `last_failure.code` 是该值 | 是（兼容旧呈现） |
| `codex_poll` 返回 `status: "idle"` 且 `last_failure.code` 是该值，并匹配本会话此前看到的 `running` 回合（同一 turn，可关联到 thread） | 是，一次有效 |
| `status: "idle"` 的历史额度错误，但没有对应的待取回回合（或重复 poll） | 否，避免把旧失败当新中断 |
| `result.isError` 的 `error.info.code` 是该值，或错误信息含该精确代码 | 是（兼容旧呈现） |
| 显示文本恰好是 `status: failed (CODEX_QUOTA_EXCEEDED)` | 是（兼容旧呈现） |
| 成功回答里出现 “quota” 一词，或普通完成结果残留旧的 `last_failure` | 否 |
| `codex_status` / `codex_quota` / 其他工具返回同名代码 | 否 |
| `CODEX_TIMEOUT`、`CODEX_MODEL_UNAVAILABLE`、普通 `CODEX_TURN_FAILED` | 否 |

重置时间只从 `quota.resetAt`、结构化 `resetAt` 或失败消息中的 ISO 时间读取并标准化。插件的提醒**不嵌入任意原始错误全文、用户提示、Codex 回答或思维链**，减少把不可信外部文本带进提醒的表面。

## 5. 追加提醒的契约

插件监听 DSH `tools/post-execute`（waterfall）。它先 `await next()`，保留其他监听器的决定，然后：

- 非额度结果：原样返回 `decision`，不改变工具结果；
- `decision.kind === "block"`：不改写；
- 其他监听器已用 `decision.value` 重写结果：不破坏二者择一约束，记录 `lastInternalError`，不追加；
- 正常额度失败：浅拷贝 `accept` 决定，把**一个** `text` block 追加到 `result.content` 末尾。原数组不原地修改。

提醒核心内容：

1. 指明 `CODEX_QUOTA_EXCEEDED`，要求不重试、不轮询、不换模型规避额度；
2. 给出工作区检查结果；
3. 给出绝对路径 `PROGRESS.md`、`CONTINUE.md` 与内容上限；
4. 说明手动模式（默认）下用户必须人工转交；**不要**用 `codex_ask`/`codex_poll` 由 DSH 自己转交，也不要声称已经发送。若该会话已获用户授权进入自动模式，则告知等待内置 Advisor 的定时续跑；DSH 仍不自行发送。
5. 下一窗口必须绑定真实工作区。本包内置 fork v0.13.0 支持 per-call cwd，显式传 cwd；若 `CODEX_CWD_NOT_ALLOWED` 找用户调整允许目录。只有另外安装原作者上游 v0.11.17 时才使用其无 cwd 的做法：修 DSH 会话目录或 config 回退，并新开线程。旧线程 cwd 错了就新开线程。

提醒是给模型的指令，不是安全强制。插件不保证任意模型一定遵循提醒；用户应在转交前检查两个文件。这比“静默声称已保存”更诚实。

## 6. 工作区：这不是模型幻觉

### 6.0 先分清仓库与版本口径

本版（v1.3.0，2026-12-22）的包内口径：

- 原作者 **Awenforever/dsh-codex-advisor**，公开 tag `v0.11.17`（`b67fa1a`）和 main `4a46f0a`：**没有** per-call `cwd` 参数，也没有 `allowedCwdRoots`。它通过 DSH `workingDirectory.ensure(agent)` 取 cwd，取不到才回退到 config 的 `cwd` 或 `process.cwd()`。
- **包内直接包含** `chunbo824-tech/dsh-codex-advisor` fork **v0.13.0**（源提交 `5501a896c7a4a79d77598a9315a0d95088f789d0`）：在前述 fork 补丁上又加了卡片开关、按会话授权的自动续跑等。它不再自报 `0.11.17`；`vendor/dsh-codex-advisor/` 是 Host 副本，根 `client.js` 是只改了模块 id 的副本（见 vendor PROVENANCE）。
- 本插件自身仓库/Release 是 `chunbo824-tech/dsh-codex-quota-handoff`。v1.3.0 起下载包**包含**上述 Advisor fork，不再需要另装；本文“显式 cwd / allowedCwdRoots”与自动模式指导适用于该包内 fork。原作者上游公开 v0.11.17 仍不在包内，也没有这些接口。两仓库的重新分发都保留原作者 MIT 署名。

### 6.1 已见的真实故障链

在一次实际调用中，上层用 `codex_ask(new_thread=true)` 但省略了 `cwd`，并相信工具描述里的“默认使用 DSH 会话工作区”。之后 `codex_status` / 线程状态记录的 `cwd` 是 DSH 的 profile 目录（`<DSH_HOME>\profiles\<name>`），不是用户工程目录。Codex 在收到“读项目文档”的请求后正确地报告只能访问当前目录，没有读到文件。现有日志只记录了最终的线程 cwd，未记录 resolver 中间值，因此不能断言具体是哪一步回退；可确定的是这是上层解析/配置的结果，而不是 Codex 自发编造路径。

这是确定性的调用与解析结果，不是模型编造：

- **默认路径/回退问题**：`dsh-codex-advisor` 在未给 cwd 时先向 DSH `workingDirectory.ensure(agent)` 取值，取不到可用值时会回退到配置 cwd 或进程 `process.cwd()`；DSH Host 进程的当前目录可以是 profile/launcher 的目录，而非用户正在讨论的项目目录。仅凭“当前 shell 目录”或工具说明就假设一致并不可靠。
- **权限边界问题（fork 特有）**：即使后来显式传真实项目 cwd，我们使用的 fork 的 `allowedCwdRoots` 不包含该项目时，会以 `CODEX_CWD_NOT_ALLOWED` 拒绝。Codex 的“只能访问当前目录”是遵守工作区边界，不是拒绝合作，也不是权限被模型“幻觉”丢了。公开上游 v0.11.17 无此参数/配置，不要对该版本照抄这一步。

因此根因有两层：**工作目录绑定与验证缺失** + **插件允许目录配置未覆盖项目**。把责任归为“模型幻觉”会掩盖集成缺陷。

### 6.2 架构如何防范

- 可信来源改为 DSH `workingDirectory.ensure(exec.agent)`，绑定到当前会话的实际 agent，**绝不**用 `process.cwd()` 选交接文件目录。
- `classifyWorkspace` 对根目录做 `realpath` 并做包含检查：
  - 在 DSH home（`$DSH_HOME` 或 `~/.dsh`）内 → 判为 `DSH_HOME_WORKSPACE`，不给出 `.codex-handoff` 路径；
  - 配置了 `workspaceRoots` 时必须在某个白名单根目录内，否则 `OUTSIDE_ALLOWED_WORKSPACES`；
  - 根目录缺失/不可解析 → `WORKSPACE_UNRESOLVED`；
  - 配置的交接子目录逃出工作区 → 配置阶段即拒绝；
  - 对 `.codex-handoff` 与两个目标文件沿**已经存在**的路径组件逐个解析符号链接/Windows 目录联接并做包含检查；一个已有目录链接或文件链接解析到工作区外、或悬空 → `HANDOFF_PATH_UNSAFE`。这补上了只比较工作区根字符串可能被链接绕过的缺口。插件不写文件，不能代替最终写入工具的防 TOCTOU/链接检查。
- 工作区不安全时，提醒改用 `WORKSPACE CHECK FAILED (...)`：明确**不要在 profile/`process.cwd()`/猜的目录写交接文件**，先让用户把工作区绑定修到真实项目，再按 fork 或上游各自接口新开线程。
- `CONTINUE.md` 必须以真实项目的绝对路径开头；交给新 Codex 窗口时必须绑定该工作区，不用默认值、不复用绑定错目录的旧线程。
- 可选 `workspaceRoots` 是第二道范围限制；它与 `dsh-codex-advisor` 的 `allowedCwdRoots` 是不同层，不能互相替代。前者限制本插件给出交接路径，后者限制 Codex advisor 能否启动在某个 cwd 的线程。

### 6.3 使用者的工作区检查表

调用 Codex 前：

1. DSH 会话目录 = 真实项目根目录；读一次 `codex_status` 的线程 `cwd`，与真实路径比较。
2. **使用本包内置的 fork v0.13.0**：`advisor.allowedCwdRoots` 只加入该目录；`codex_ask` 新线程显式传 `cwd`；若旧线程 cwd 错，用 `new_thread: true` 新开；拒绝时不要扩成全盘。自动续跑到期时也使用同一绑定 cwd，并拒绝 DSH home 或白名单外的工作区。
3. **若用原作者上游 `Awenforever/dsh-codex-advisor` 公开 v0.11.17**：不要传它没有的 cwd 参数或配置；通过 DSH 会话工作目录（或该源码支持的 config cwd 回退）把真实项目设为 cwd，然后新开线程并核对 `codex_status`。旧线程不会自动迁目录。

## 7. 安全与隐私

- quota 监听层（`index.js` 的 applyQuota + `lib/`）只导入 `node:path`/`node:fs`/`node:os` 等内置模块，无网络、无子进程、无安装脚本。包内 vendored Advisor 会按其原有行为启动本机 Codex app-server、调用模型；它无第三方运行时依赖，Client 只请求本机 DSH 路由。
- quota 监听层不读取 Codex 的登录凭证、不调用 Codex、不向外部上传内容。自动模式的续跑由包内 Advisor 发送到同一个 Codex 线程；如果 cwd 下的 `CONTINUE.md` 是安全常规文件，其内容会作为指令发给 Codex（用户开启自动模式即授权了这一路径），因此 UI 提醒用户在等待前审阅并删除秘密。
- quota 监听层的状态不把 Codex 的回答、用户原始请求、工具参数全文或日志写入插件状态；追加提醒只含固定的安全模板、已验证的 ISO 时间、短 ID 与绝对工作区路径。Advisor 自身沿用其既有的会话摘要/状态文件（`~/.dsh/codex-advisor`）。
- 不写 `PROGRESS.md` / `CONTINUE.md`：这是 DSH 在看到提醒后用自己的正常文件工具完成的。用户应在转交前审阅、删去秘密。
- 插件的安全边界止于“提醒 + 建议路径”；它不能强迫模型服从，也不能替代 OS/DSH 的权限控制。没有扩展真实权限的代码。

## 8. 失败模式

| 故障 | 行为 |
|---|---|
| 没有 `workingDirectory` 服务 / 没有 `exec.agent` | `WORKSPACE_UNRESOLVED`，只提醒修复，不猜目录 |
| `workingDirectory.ensure` 抛错 | 同上，状态记录脱敏后的错误消息 |
| 会话工作区实际位于 DSH home | `DSH_HOME_WORKSPACE`，不给交接路径 |
| 配置了 `workspaceRoots` 但工作区不在其中 | `OUTSIDE_ALLOWED_WORKSPACES` |
| 交接目录或文件已有符号链接/目录联接指向工作区外 | `HANDOFF_PATH_UNSAFE`，不给交接路径 |
| `codex_poll` 延迟返回 idle + last_failure，但找不到本会话先前观察到的运行回合 | 不提醒；历史失败不能被当成本次中断 |
| Codex 工具失败不是额度 | 不改工具结果、不提醒 |
| 其他插件用 `value` 重写了决定 | 不追加，保留重写结果，状态记 `lastInternalError` |
| Host 在返回结果前崩溃 / 直接在没有 DSH 的 Codex App 里耗尽额度 | 插件收不到事件，不能提醒。这是事件驱动方案的明确边界 |
| DSH 模型忽略提醒 | 插件不是强制器；用户检查文件是否真的出现 |
| 自动模式开启但 DSH 被关闭/重载 | 权限与计时器只在当前 Host 内存；回到手动模式，不补发旧任务 |
| 到达 5h01m 时工作区不安全 | 自动发送被拒绝，状态 `failed`，不把文件内容发出去，不循环重试 |
| 到达时网络/代理断开，或额度仍不足 | 状态 `failed` 并显示错误，只尝试一次；用户重新开关可显式授权重试 |
| 自动发送成功前用户又完成了一次普通轮次 | `markSuccess` 取消旧计时，不重复发送 |

## 9. 兼容性与测试策略

- 运行目标：DSH `0.3.0-rc.4` 的 Host `tools/post-execute` / `workingDirectory` 契约。
- 识别目标：包内 `chunbo824-tech/dsh-codex-advisor` fork v0.13.0 的 `codex_ask` / `codex_poll` 输出；原作者公开 tag `v0.11.17` 与 main `4a46f0a` 仅作来源/接口比较，其基本额度失败结构相同但没有 fork 的 cwd、自动续跑。quota 层只依赖结果事实“工具名 + 结构化 code + 可选 reset/quota 字段 + 短 ID”，以及本插件自己观察到的 running → terminal 关联。
- 单元测试使用 Node 内置 `node:test`，不调用真实 Codex、不消耗额度、不触网。v1.3.0 quota 层 25 项，覆盖配置、直接/延迟轮询额度错误真假阳性、历史失败防重、turn/thread 关联且一次有效、重置时间、路径包含/白名单、DSH home 拒绝、交接路径符号链接逃逸、提醒文本、追加决定及每会话诊断。已复制的 Advisor v0.13.0 另有 88 项测试，其中 8 项验证自动模式：精确 18,060,000ms、按会话、反复观测去重、取消/重开、成功取消旧计划、失败不循环、工作区拒绝、经真实 `codex_ask` 工具结果的定时武装和到期发送。两者均用 fake app-server/可控时钟，不触发真实额度。
- 发布前执行 `npm test`、`npm pack --dry-run`，对真实 DSH 做本地 bundle 安装验证；实际额度耗尽不在发布验证中刻意制造，若未做端到端额度触发须明确标注。

## 10. 致谢与引用

- **DeepSeek Harness（DSH）**：Host 插件、`tools/post-execute` waterfall、`workingDirectory`、工具注册与 bundle 契约来自该平台。本插件只使用公开契约，没有复制宿主源代码。DSH 以 MIT 许可发布：<https://github.com/deepseek-ai/deepseek-harness>。
- **Awenforever/dsh-codex-advisor**（原作者，MIT）：提供了持久 Codex 会话、`codex_ask` / `codex_poll`、额度错误与配额字段、UI 和本机 Codex 登录复用。v1.3.0 包内的 vendor/客户端副本保留其 MIT 许可与署名。上游：<https://github.com/Awenforever/dsh-codex-advisor>，公开 tag `v0.11.17` / main `4a46f0a`。
- **chunbo824-tech/dsh-codex-advisor**（MIT 上游项目的 fork，v0.13.0 / main `5501a89`，基于 `4a46f0a`）：本包直接内置了这个 fork 的 Host 与 Client（根 client 仅按 DSH 模块契约改 id）。它含 per-call `cwd`、`allowedCwdRoots`、模型回退以及 v0.13.0 的可选自动续跑。仓库：<https://github.com/chunbo824-tech/dsh-codex-advisor>，见其中 `docs/LOCAL-PATCHES.md`。
- Node.js 内置模块：无其他第三方依赖。

Markdown 链接使用相对仓库路径；外部链接只在上面的致谢和 README 中作为署名引用，不在运行时访问。
