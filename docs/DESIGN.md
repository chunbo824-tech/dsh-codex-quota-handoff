# 设计说明：把额度中断变成一次安全的人工交接

## 1. 目标与边界

用户的最终目标不是“自动续跑 Codex”，而是在 Codex 的 5 小时额度或账户用量窗口耗尽时：

1. DSH 侧能及时看见这次额度失败；
2. DSH 被明确提醒保存工程进度；
3. DSH 为**新开的** Codex 窗口准备一份自包含的继续任务说明；
4. 这份说明**不自动发送**，由用户检查并转交。

这是一个与具体业务项目无关的通用工具：不包含任何项目的任务、路径、账户、规则或领域知识。

非目标：

- 不申请、购买或绕过 Codex 配额；不切换账户、模型或供应商来规避限制。
- 不自动恢复旧线程或自动发送 `codex_ask`。
- 不替代 `dsh-codex-advisor`，不 fork 或修改它。
- 不在后台常驻另一个模型或轮询 Codex；不消耗模型额度。
- 不替 DSH 编造工程进度。只提醒 DSH 根据它实际掌握的证据写“已完成、未验证、下一步”。

## 2. 为什么是 DSH Host 插件，而不是独立守护进程

目标事件已经存在于 DSH Host：`dsh-codex-advisor` 的 `codex_ask` / `codex_poll` 失败结果。DSH 官方给 Host 插件提供了 `tools/post-execute` waterfall 和 `workingDirectory` 服务，因此可以：

- 在**同一个 DSH 会话、同一个工具结果**返回模型前截获它；
- 用当前 `exec.agent` 解析会话真实工作目录；
- 向该工具结果追加一段文字提醒，让 DSH 在下一步直接看到；
- 不启动第二个进程、不新建模型调用、不持久化完整聊天或日志。

因此本仓库交付的是一个纯 Host DSH 插件；其 `index.js` 就是 DSH Host 进程内的监听脚本。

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
   └─ user reviews files and opens a NEW Codex window
              └─ user passes CONTINUE.md manually (nothing auto-sent)
```

状态只存在两个地方：

- DSH 的会话日志自然包含追加了提醒的工具结果；它可被会话恢复、审计和展示。
- 插件进程内**按 DSH 会话隔离**地只留很小的 `lastIncident` 元数据供只读诊断 `quota_handoff_status` 使用（工具名、错误码、重置时间、线程/轮次 ID、工作区安全检查码）。它只在提醒真正追加进工具结果后才更新；只证明本会话识别到并追加了提醒，不证明 DSH 已写文件。另有一个仅供延迟轮询关联的内存 `pending` 回合记录（不是诊断结论）。插件**不写自己的状态文件**，重启即清空这两份内存状态；不重新注入旧提醒。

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
4. 说明用户必须人工转交，明确禁止用 `codex_ask`/`codex_poll` 发送；
5. 下一窗口必须绑定真实工作区。若你安装的是带 per-call cwd 的 `chunbo824-tech` fork，显式传 cwd；若 `CODEX_CWD_NOT_ALLOWED` 找用户调整允许目录。若你用的是公开上游 v0.11.17，它没有 per-call cwd，应修 DSH 会话目录或 Advisor 的 config 回退，并新开线程。旧线程 cwd 错了就新开线程。

提醒是给模型的指令，不是安全强制。插件不保证任意模型一定遵循提醒；用户应在转交前检查两个文件。这比“静默声称已保存”更诚实。

## 6. 工作区：这不是模型幻觉

### 6.0 先分清仓库与版本口径

截至核对时：

- 原作者 **Awenforever/dsh-codex-advisor**，公开 tag `v0.11.17`（`b67fa1a`）和 main `4a46f0a`：**没有** per-call `cwd` 参数，也没有 `allowedCwdRoots`。它通过 DSH `workingDirectory.ensure(agent)` 取 cwd，取不到才回退到 config 的 `cwd` 或 `process.cwd()`。
- 本项目实际安装/联调的 **chunbo824-tech/dsh-codex-advisor** fork，main `a8683ea`（实质补丁提交 `51e5637b1ca3af5388eb99a2a71988990bcedcdd`，父提交 upstream main `4a46f0a`；`a8683ea` 只补文档/元数据）：保留 `version: "0.11.17"` 字段（所以只看版本号会误认），新增 per-call `cwd`、`allowedCwdRoots`、跨目录需要 `new_thread` 等补丁（[LOCAL-PATCHES](https://github.com/chunbo824-tech/dsh-codex-advisor/blob/main/docs/LOCAL-PATCHES.md)）。
- 本插件自身仓库/Release 是 `chunbo824-tech/dsh-codex-quota-handoff`。它的下载包不包含任何 Advisor。本文“显式 cwd / allowedCwdRoots”的指导仅适用于上述 fork；原作者上游使用第 6.3 节的 B 方案。两仓库的重新分发都保留原作者 MIT 署名。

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
2. **若用我们 fork 的 `chunbo824-tech/dsh-codex-advisor` main（代码提交 `51e5637`）**：`allowedCwdRoots` 只加入该目录；`codex_ask` 新线程显式传 `cwd`；若旧线程 cwd 错，用 `new_thread: true` 新开；拒绝时不要扩成全盘。
3. **若用原作者上游 `Awenforever/dsh-codex-advisor` 公开 v0.11.17**：不要传它没有的 cwd 参数或配置；通过 DSH 会话工作目录（或该源码支持的 config cwd 回退）把真实项目设为 cwd，然后新开线程并核对 `codex_status`。旧线程不会自动迁目录。

## 7. 安全与隐私

- 运行时仅导入 `node:path`、`node:fs`（只读 `realpathSync` / `lstatSync` 检查链接）、`node:os`，无网络、无子进程、无安装脚本、无第三方运行时依赖。
- 不读取 Codex 的登录凭证；不调用 Codex；不向外部上传内容。
- 不把 Codex 的回答、用户原始请求、工具参数全文或日志写入插件状态。追加提醒只含固定的安全模板、已验证的 ISO 时间、短 ID 与绝对工作区路径。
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

## 9. 兼容性与测试策略

- 运行目标：DSH `0.3.0-rc.4` 的 Host `tools/post-execute` / `workingDirectory` 契约。
- 识别目标：实际依赖的 `chunbo824-tech/dsh-codex-advisor` fork（代码提交 `51e5637`）的 `codex_ask` / `codex_poll` 输出（包版本字段仍写 0.11.17，不能只用版本号识别）；本轮还直接比对了原作者公开 tag `v0.11.17` 与其 main `4a46f0a` 源码。上游有同一结构化额度失败，**没有** fork 的 cwd 接口；上述按版本的说明已分清。只依赖结果事实“工具名 + 结构化 code + 可选 reset/quota 字段 + 短 ID”，以及本插件自己观察到的 running → terminal 关联。
- 单元测试使用 Node 内置 `node:test`，不调用 Codex、不消耗 Codex 额度、不触网。v1.1.0 共 25 项，覆盖：配置、直接/延迟轮询额度错误真假阳性、历史失败防重、以 turn/thread 关联且一次有效、重置时间、路径包含/白名单、DSH home 拒绝、交接路径符号链接逃逸、提醒文本、追加决定不破坏结果、每会话诊断隔离、只在追加后更新诊断、cleanup。
- 发布前执行 `npm test`、`npm pack --dry-run`，对真实 DSH 做本地 bundle 安装验证；实际额度耗尽不在发布验证中刻意制造，若未做端到端额度触发须明确标注。

## 10. 致谢与引用

- **DeepSeek Harness（DSH）**：Host 插件、`tools/post-execute` waterfall、`workingDirectory`、工具注册与 bundle 契约来自该平台。本插件只使用公开契约，没有复制宿主源代码。DSH 以 MIT 许可发布：<https://github.com/deepseek-ai/deepseek-harness>。
- **Awenforever/dsh-codex-advisor**（原作者，MIT）：本插件与其 `codex_ask` / `codex_poll`、额度错误及配额字段的输出约定配合，尤其感谢它让 DSH 会话可复用本机 Codex 登录；未复制或修改其代码，也不把它作为运行时依赖。上游：<https://github.com/Awenforever/dsh-codex-advisor>，公开 tag `v0.11.17` / main `4a46f0a`。
- **chunbo824-tech/dsh-codex-advisor**（MIT 上游项目的 fork，main `a8683ea`，实质补丁提交 `51e5637`，父提交 `4a46f0a`）：本机实际安装的 Advisor 检出，自报 `version: 0.11.17` 但含 per-call `cwd` / `allowedCwdRoots` 等本地补丁；本插件文档中依赖这些能力的指导仅适用于它。仓库：<https://github.com/chunbo824-tech/dsh-codex-advisor>。
- Node.js 内置模块：无其他第三方依赖。

Markdown 链接使用相对仓库路径；外部链接只在上面的致谢和 README 中作为署名引用，不在运行时访问。
