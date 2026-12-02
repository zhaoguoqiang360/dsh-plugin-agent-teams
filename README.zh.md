# dsh-plugin-agent-teams

[English](README.md) | 中文

为 DeepSeek Harness 提供长生命周期的终端与智能体。用它启动的工作在会话结束后继续运行，可以随时查看和操控，也能在 [Herdr](https://herdr.app) 窗口中由你亲自接管。

> **需要说清楚的点。** 这个包按它所支撑的工作形态命名——你会反复回到的持久终端/智能体会话。具体实现是 [herdr](https://herdr.app)：这些工具驱动的是 `herdr-core`（`hc`）与 `herdr-app`。它不提供 DSH 自身的子代理协作能力，那是内置的。
>
> **和别的 "agent teams" 包不是一回事。** DSH 本身自带 Agent Teams（子代理编排），社区里也有若干名字相近的无关包。这个是**终端/智能体会话管理器**：启动长生命周期的程序、读取并操控它们、等待它们结束，并在 Herdr 窗口里安排它们。如果你想找的是子代理编排，你不需要安装它。

## 前提

- 已安装 **Herdr**，提供 `~/.local/bin` 下的 `hc` 与 `herdr-app`。
  终端类工具只需要 `hc`；窗口类工具需要 Herdr.app 处于运行状态。
- 不需要 API 密钥，也不联网。

## 安装

```sh
dsh plugin --profile <profile> add dsh-plugin-agent-teams
```

或在 **插件 → 添加插件** 中选择本目录。

## 工具

| 工具 | 作用 |
|---|---|
| `agentteams_list` | 列出终端：地址、程序、状态、目录与父终端 |
| `agentteams_terminal_run` | 启动程序；`background` 立即返回地址 |
| `agentteams_terminal_read` | 打印终端屏幕与回滚历史 |
| `agentteams_terminal_status` | 单个终端的状态、代理状态、退出码、前台进程 |
| `agentteams_wait` | 等待终端停止工作或输出指定文本，无需轮询 |
| `agentteams_send` | 输入文本并回车，用于操控运行中的智能体 |
| `agentteams_keys` | 按键：`enter`、`esc`、`up`、`ctrl+c`、`f5` |
| `agentteams_interrupt` | 打断当前回合，不结束程序 |
| `agentteams_put` | 把本地文件送到终端所在机器 |
| `agentteams_terminal_kill` | 结束程序，可选同时移除终端 |
| `agentteams_templates` | 列出可按名称启动的智能体模板 |
| `agentteams_machine` | 列出可经 SSH 访问的其他机器 |
| `agentteams_exec` | 在本机或其他机器上跑一条短命令 |
| `agentteams_file` | 在其他机器上读、写、改文件 |
| `agentteams_window` | 列出空间与标签页，或执行 Herdr 窗口命令 |
| `agentteams_window_commands` | 列出全部窗口命令及其参数 |
| `agentteams_shot` | 把窗口帧存为 PNG 并返回路径 |

## 何时使用

内置 shell 工具仍适合快速、有界的命令。这组工具面向必须**超越会话、可被观察、或耗时较长**的工作：构建、测试套件、开发服务器，以及你可能想亲自接管的任务。在后台启动，然后等待，而不是轮询。

## 注意事项

- **调用超时不代表程序已停止。** 重跑前先用 `agentteams_list` 确认。
- **受阻的程序不会被强行推进。** 终端在等人处理时，`agentteams_send` 会拒绝，除非你决定后带 `force` 重试。
- **只清理它自己启动的终端。** 插件会列出本机全部终端（包括你的其他工作），但不会动它们。
- **不暴露 `hc server stop` / `restart`** ——它们影响所有终端。
- **截图是“看”，不是“描述”。** `agentteams_shot` 返回路径，再用读图工具读取，模型才能真正检查布局。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `hcPath` | 自动 | `hc` 路径 |
| `appPath` | 自动 | `herdr-app` 路径 |
| `maxResultBytes` | 49152 | 单次结果上限 |
| `timeoutSeconds` | 180 | 单次调用上限（1–900） |
| `guidance` | `true` | 是否向系统提示加入使用说明 |

## 许可

MIT
