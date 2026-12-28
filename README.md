# dsh-codex-quota-handoff

Codex 额度中断后，quota 1.6.2 给 DSH 提供 DART 核验过的新窗口背景。内置 Codex Advisor，支持 DSH 工具结果和 Codex PostModelRequest Hook 两个入口。

## 痛点与解决什么

额度中断时，旧对话里的进度、任务的实际验收结果和副作用可能不同步。DART 从 SQLite 事件账本读回同一版本的目标、验收和未决操作，并生成一份可交给新窗口的简短恢复包。

## 安装与怎么用

1. 使用 Node.js 22+、DSH 0.3.0-rc.4 系列或 0.4.0-rc.1 与 DART Core 0.2.0。通过 DSH 插件管理添加本地包，并在插件里[配置 DART 账本和工作区](docs/DART-RECOVERY.md)。已单独安装 Codex Advisor 时，先禁用它以免重复注册工具。
2. 等 DSH 的 Codex 调用报告额度耗尽，或让已启用的 Codex Hook 把同类事件写入本机 spool。DSH 可调用 `quota_handoff_status` 检查当前事件和工作区。
3. **手动模式（默认）**下，用 `quota_handoff_resume` 读取恢复包。将返回的 `context` 交给同工作区的新窗口。任务的执行、验收和副作用核对由 DART 的现有命令推进。
4. **自动模式**通过 Codex Advisor 卡片按 DSH 会话启用。确认恢复包后，等到重置时间后 1 分钟。有时 Codex 不提供重置时间，此时使用失败后 5 小时 01 分钟。到期后重新读账，将新窗口背景递交给已授权的 DSH 会话。等待交接期间请勿关闭 Codex 或 DSH。关闭或重载 DSH 会清除当前计时。

## 工作区和外部 Hook

- DSH 自己解析当前会话工作区。`dartRecovery.workspaces` 必须绑定该真实目录。quota 的 `workspaceRoots` 用于限制交接来源。Advisor 普通工具另有 `allowedCwdRoots` 配置。
- 默认关闭 `externalBridge`。开启需要提供非空 `workspaceRoots`。Hook 写入本机 spool 的内容是 session、turn、cwd、重置时间和转录路径等元数据。
- 用 `quota_handoff_setup` 的 `status` 检查 Hook。通过工具安装需要在配置中开启 `allowHookSetup` 并明确授权，或者按工具返回的指引手动安装。安装后仍需在 Codex 自身的 Hooks 界面确认信任。

## 增强评估

`enhancedEvaluation: true` 启用 `PROGRESS.md`、`CONTINUE.md`、`MANIFEST.json` 的生成工具和[原文档校验](docs/HANDOFF-CONTRACT.md)。这些文件补充说明，DART 恢复包仍然是新窗口的任务背景。

## 开发与打包

运行 `npm test`。本地完整联调可将 `DART_TEST_PYTHON` 指向安装了相邻 `dart-core` 交付版本的 Python，测试使用临时 SQLite 账本和模拟 DSH Host。执行 `npm pack --dry-run` 可检查发布内容。

## 致谢

内置 Advisor 源自 `chunbo824-tech/dsh-codex-advisor` v0.15.0 fork，基于 Awenforever 的 Codex Advisor，运行在 DeepSeek Harness 上。包内来源和本地补丁见 [vendor 说明](vendor/dsh-codex-advisor/PROVENANCE.md)。许可证为 [MIT](LICENSE)。
