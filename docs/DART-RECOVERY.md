# DART 恢复交接

quota 1.6.2 支持 DSH 0.4.0-rc.1，使用 DART Core 0.2.0 从已提交的 SQLite 事件账本生成新窗口背景。DSH 内部额度失败和 Codex Hook 回传的额度失败都进入 `quota_handoff_resume`。插件在可信配置里按工作区绑定一个 DART 项目及可选任务。

## 配置

将 `dart-core` 安装到专用 Python 环境。用该环境的绝对 Python 路径配置插件。SQLite 路径指向对应工作区的实时 DART 账本。

```yaml
dartRecovery:
  pythonExecutable: 'C:\dart-env\Scripts\python.exe'
  workspaces:
    - workspace: 'D:\work\project'
      database: 'D:\work\project\.dart\runtime.sqlite'
      projectId: project-a
      taskId: task-a  # 可省略，省略时显示项目摘要
enhancedEvaluation: false
```

`workspace` 按真实目录精确匹配。工作区、解释器和数据库路径由插件配置提供。工作区缺少绑定时显示 `E_DART_UNBOUND`。账本缺失、损坏或项目与任务无法定位时显示 `E_DART_UNAVAILABLE`。DART 原恢复包会提示投影缓存异常、检查点状态和未决副作用。

## 交接与继续

1. 原 DSH 会话或 Hook 创建的交接会话调用 `quota_handoff_resume`。工具按该会话的当前额度事件及实际工作区取回恢复包。
2. 将包的 `context` 作为同工作区新窗口的背景。它使用 DART 的 `<RESUME version="1">` 模板，包含项目目标和约束、任务与验收、派发门和未决 Effect／exposure、安全下一步。
3. 需要执行时，由 DART 操作员或现有调度器读取实时状态，通过正常的恢复、核对和派发命令推进。需要用 DART 启动新的 Codex 会话时，已获 DART 授权的工作器可以使用 `CodexWorker.run_recovery`。该入口重新读取背景，并走通常的 Attempt 认领和启动前 exposure 登记。Hook 只报告额度事件，单独启动的 Codex 会话所产生的操作仍需按 DART 规则核对。

启用卡片的自动模式后，Advisor 用 DART 读回作为定时条件。在 `resetAt + 1 分钟`，或无重置时间时在失败后 5 小时 01 分钟，再次从 DART 取包并向原授权 DSH 会话递交背景。到期时检查会话、事件和工作区绑定。卡片的“已发送”表示 DSH 已接收交接通知。DART 的 P5 额度读回、§8.3 核对和单次派发授权仍决定任务何时执行。

## 增强评估

在插件配置设置 `enhancedEvaluation: true` 后，两个额度入口都会提示生成旧三件套，工具 `quota_handoff_template` 和 `quota_handoff_validate` 也会启用。文档仍按 [v1.0.0 合同](HANDOFF-CONTRACT.md) 绑定当前事故并校验。把文档作为补充说明提供给用户。恢复包、DART 验收和派发裁决继续使用相同的 SQLite 数据和路径，附加文档的校验结果只影响附加文档的报告。
