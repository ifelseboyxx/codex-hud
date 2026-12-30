<div align="center">

<img src="assets/logo.png" width="84" alt="codex-hud logo">

# codex-hud

**面向 OpenAI Codex CLI 的零凭据实时终端 HUD 与官方原生 MCP Statusline Provider。**<br>
实时展示模型胶囊、目录与 Git 状态、会话耗时（`◷`）、解码 `token/s` / TTFT / Cache%、10 格上下文进度条、5h/7d 配额倒计时与耗尽预测（`~0% ETA`）及已激活 Skills / 外部 MCP / 子代理——零网络，零运行时依赖。

这是面向 OpenAI Codex CLI 的原生状态栏 HUD。它通过官方 Codex 插件市场安装，零凭据、零运行时联网，不是 Claude Code 插件。

[![CI](https://github.com/ifelseboyxx/codex-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/codex-hud/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
[![Stars](https://img.shields.io/github/stars/ifelseboyxx/codex-hud)](https://github.com/ifelseboyxx/codex-hud/stargazers)

[安装与升级](#安装与升级) · [显示效果](#显示效果) · [溢出检视](#溢出检视) · [配置与自定义](#配置与自定义) · [卸载](#卸载) · [English](README.md)

<img src="assets/preview.svg" width="100%" alt="Codex HUD 原生底栏，展示模型、Git 变更、上下文、配额和两个外派任务的进度">
<br>
<sub>默认 <code>full</code> 预设与 <code>tmux --preset supplement</code> 伴随栏：身份与性能遥测、10 格上下文进度条、5h/7d 配额耗尽预测与活动明细</sub>

</div>

## 为什么做这个

Codex CLI 内置的 `[tui] status_line` 虽已支持自动折行，但缺少工作区目录名与 Git 脏状态/stash 标志、会话已持续耗时（`◷`）、解码吞吐（`token/s`）、上轮精确 TTFT、单轮 Prompt Cache 命中率与骤降告警、10 格可视化上下文进度条、5h/7d 配额倒计时与超速耗尽预测（`~0% ETA`），以及本次会话到底调用了哪些 Tools、Skills、MCP 与子代理。

`codex-hud` 按清晰语义分行排布（`[Model] │ 目录 git:(...) │ ◷ 耗时 │ token/s · TTFT · Cache%` 搭配 `Context █░░░░░░░░░ % │ 5h | 7d` 及已调用活动）——由单一纯函数 `SnapshotViewModel` 驱动 **5 个数值完全一致的渲染面**，始终坚守**零二进制补丁、零 PTY 劫持、零凭据接触、零网络请求、零外部运行时依赖**。

### 与官方内置底栏及 `yetone/magpie` 的共存

- **原生 MCP 模式（`codex-cli >= 0.171.0`）**：直接接管 Codex TUI 底栏，提供 `full` / `compact` / `agents` / `minimal` / `zen` 预设并严守 Codex 4 行底栏上限。`0.171–0.173` 通过 v1 `text` `\n` 硬换行渲染清晰多行，`cli_version >= 0.174.0` 自动解锁 `col`/`badge` 原语。
- **外置伴随模式（全版本 Codex CLI 可用）**：默认启用 **`supplement` 预设**（仅补充官方底栏缺失的指标，不重复刷屏）。由于 Codex 同一时刻仅允许 1 个 `status_line_provider`，`yetone/magpie` 用户既可在 `/statusline` 切换为 `codex-hud`，也可保留 `magpie` 在底栏并同时运行 `codex-hud watch`、`tmux` 或 `-p` 零冲突互补。

## 显示效果

在 Codex CLI 原生底栏（`S1`，`full` 预设；`0.171–0.173` 与 `>= 0.174.0` 均为紧凑 2–3 个语义行，常规 3 行高度窗口下不再将 Skills/MCP 挤出第 4 行截断，极矮/极窄终端仍遵循宿主窗口约束）中，身份与性能指标居前，随后是 10 格上下文进度条与 5h/7d 配额倒计时/耗尽预测，第 3 行直接聚焦本会话实际激活的 Skills、已挂载/活跃的外部 MCP（自动过滤 Codex 内置伪 MCP）以及子代理（空会话收敛为 2 行）：

```text
[gpt-5.3-codex ◕ high · Fast] │ codex-hud git:(main ↑1) 6f +503 -149 │ ◷ 15m │ 52.4 token/s · TTFT 2.5s · Cache 98% │ [cmp:1]
Context ███░░░░░░░ 34% (162k/475k) │ 5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h) │ cost $0.42
◐ MCPs (3): ◐ context7, github, sqlite │ ◐ Agents (1/2): ◐ security_audit, ✓ test_runner │ ✓ Skills (2): codebase-design ×2, tdd
```

在外置 ANSI 伴随模式（`codex-hud bar --preset full`）下，下方同步展开逐项明细：

```text
[gpt-5.3-codex ◕ high · Fast] │ codex-hud git:(main ↑1) 6f +503 -149 │ ◷ 15m │ 52.4 token/s · TTFT 2.5s · Cache 98% │ [cmp:1]
Context ███░░░░░░░ 34% (162k/475k) │ 5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h) │ cost $0.42
◐ MCPs (3) │ ◐ Agents (1/2) │ ✓ Skills (2)
◐ exec(pnpm verify) | ✓ apply_patch(src/domain/quota.ts) 300ms | ✓ exec(src/render/ansi.ts) 800ms
Skills (4): $codebase-design ×2, $tdd, codex-hud, security-and-hardening
MCPs (3): ◐ context7:query-docs | ✓ github:get_pr | ○ sqlite
Agents: ◐ security_audit:reviewer (gpt-5.3-codex) | ✓ test_runner:verifier (gpt-5.3-codex)
```

- **身份与遥测（`identity`）** — 带推理档位图标（`◔ low` / `◑ medium` / `◕ high` / `● xhigh` / `✦ max`）与 `Fast` 标识的模型胶囊、紧跟模型右侧的非默认权限提示（`⏵⏵ YOLO` / `⏵ Full Access` / `⏵ Auto-approve` / `Read Only`，默认安全态静默隐藏）、工作区目录名与无锁 Git 紧凑状态（`codex-hud git:(main ↑1) 6f +503 -149`，括号内展示冲突 `=N` 与远端 `↑↓`，括号外展示去重改动文件数 `Nf` 及宽布局下含安全上限未跟踪文本文件的 `+N -M` 增删行数，窄布局降级为 `git:(branch) Nf`）、会话已持续耗时（`◷ 15m` / `◷ 10h 35m`）、模型解码速度（`52.4 token/s`）、上轮首字延迟（`TTFT 2.5s`）、单轮缓存命中率（`Cache 98%` 及骤降 `!` 告警）与状态徽章（`[! Approval]`、`[cmp:N]`、`[! Cache -Npp]`）
- **用量（`usage`）** — 随占用变色的 10 格上下文进度条（`Context ███░░░░░░░ 34% (162k/475k)`）、5h/7d 剩余配额倒计时与超速耗尽预测（`5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h)`，已过期显示 `(reset)`，满额 `100%` 自动省略括号）及宿主上报的会话费用（支持离线美元/人民币换算）
- **活动摘要（`activity`）** — 合并在第 3 行展示本会话实际激活的 Skills（含显式 `$skill` 与成功执行的 `rtk read`/shell 读 `SKILL.md`）、已成功挂载及调用中的外部 MCP（过滤 `codex_apps`/`codex_tui`/`codex_hud`/`node_repl`/`cua_repl` 内置命名空间）与子代理，统一左置状态图标（`◐` 运行中 / `✗` 失败 / `✓` 已加载/完成）并按实时关注权重排序（`运行+失败 -> 运行中 -> 失败 -> Skills -> MCPs -> Agents`），受 `maxItemsPerLine` 控制；底层内置工具明细保留在伴随 `tools` 行、关闭 `activity` 的独立预设（如 `agents`）以及 `watch` / `-p` / Markdown 中查看
- **明细行（`tools`、`skills`、`mcps`、`agents`）** — 伴随 ANSI 模式下按宽度紧凑排布具体工具目标、显式（`$`）/隐式（`~`）/已加载 Skills、已挂载（`○`）与已调用（`◐`/`✓`/`✗`）MCP 以及子代理状态，溢出自动折叠为可点击 OSC 8 `+N more`

### 外派任务

当前 Codex 会话通过工具外派编码 Agent，该工具写出 [Agent Progress v1](docs/host-contracts.md#5-agent-progress-v1-dispatched-agent-jobs) 进度文件时，`codex-hud` 会实时显示其中最多 3 个任务，所有预设都生效，无需配置。原生底栏用它替换活动行，任务有多个时合成一行，`codex-hud bar` 则追加显示。其他客户端或其他 Codex 窗口派出的不显示。`codex-hud bar` 要靠 `--thread`、`CODEX_HUD_THREAD_ID` 或 tmux 窗格认出会话，认不出时列出本项目所有 Codex 任务。`codex-hud watch` 列出所有客户端派出的任务，并标明由谁派出。派发结束 30 秒后自动消失。

```text
◐ Gemini Rewrite intro 03:42 · run pnpm test · 17 steps · 4s ago
◌ Kimi Check facts 02:10 · read SOURCES.md · quiet 1m35s
```

### 展示预设

| 预设 | 默认场景 | 包含行模块（`lines`） | 行内片段（`segments`） | 特点 |
| :--- | :--- | :--- | :--- | :--- |
| `full` *(默认)* | 原生 MCP / 宽屏 | `identity`、`usage`、`activity`、`tools`、`skills`、`mcps`、`agents` | 全部开启 | 完整遥测与活动展示 |
| `compact` | 中等宽度终端 | `identity`、`usage`、`activity` | 全部开启 | 紧凑 3 行摘要，第 3 行直出已激活 Skill / 外部 MCP / 子代理名称 |
| `agents` | 多智能体协作 | `identity`、`usage`、`agents`、`tools`、`mcps` | `model`、`git`、`duration`、`perf`、`badges`、`context`、`quota` | 突出子代理、工具与 MCP 调用 |
| `minimal` | 窄屏终端 | `identity`、`usage` | `model`、`duration`、`badges`、`context`、`quota` | 仅模型、耗时、上下文、配额与告警徽章 |
| `zen` | 极简专注 | `usage` | `context`、`quota` | 仅上下文与配额（自动跳过 Git 与 Hooks 采集器） |
| `supplement` | 外置模式默认 | `identity`、`usage`、`activity`、`tools`、`skills`、`mcps`、`agents` | `git`、`duration`、`perf`、`badges`、`quota` | 仅补充官方内置底栏缺失指标 |

<details>
<summary><strong>指标保真度与诚实降级</strong></summary>

| 指标 | 主数据源 | 保真度 | 降级策略 |
| :--- | :--- | :---: | :--- |
| **5h / 7d 配额与耗尽预测** | MCP `StatuslineState` / Rollout `token_count`（`limit_id="codex"`） | **Exact**（余量与倒计时）/ **Forecast**（`~0% ETA`） | 展示重置倒计时（`3h51m`、`4d7h`），当预测消耗超 `1.05x` 时追加 `· ~0% ETA`（含初期平滑防抖），已过期标 `(reset)`，满额 `100%` 省略括号；API Key 无窗口时自动隐藏 |
| **会话持续耗时（`◷`）** | Rollout 文件头 `session_meta.timestamp`（回退：文件名 / SQLite `created_at` / MCP 首次见到时间） | **Exact** | 直接复用已读取的 4 KiB 文件头缓存解析（超大 `>4 MiB` rollout 亦零额外磁盘 I/O） |
| **Context 占用与压缩** | MCP `StatuslineState` / Rollout `token_usage_record` + `token_count` | **Exact** | 屏蔽 `compacted` 后 `input_tokens = 0` 哨兵帧，杜绝 `0%` 闪烁 |
| **分类 Context Breakdown** | Codex 本地协议未拆分 | **Unavailable** | 诚实省略，绝不虚构分类占比 |
| **Cache% 与异常告警** | Rollout 单轮用量（MCP 累计值仅作冷启动回退） | **Exact** | 仅在同模型连续 `>=10k` 输入且 5 分钟内跌幅 `>25pp` 时告警；跨压缩与累计值不触发 |
| **上轮 TTFT** | Rollout `task_complete.time_to_first_token_ms` | **Exact（上轮）** | 测至首个非 reasoning 输出 token；不提供盘中流式 TTFT |
| **解码速率（`token/s`）** | Rollout `item_completed(AgentMessage)` | **Approx（可见文本）** | 强制 `dur_ms >= 200 && tokens >= 16` 屏蔽 1ms flush 极值 |
| **Tools / MCPs / Skills / Agents** | Rollout 流式事件 + 可选异步 Hook | **Exact**（显式 `$skill`）/ **Approx**（隐式读 `SKILL.md`） | 严禁仅凭 `thread_spawn_edges.status = 'open'` 误判运行中 |
| **费用（Cost / Credits）** | 仅 MCP `StatuslineState.thread.usage.cost` | **Exact（宿主上报）** | 无内置静态价目表；支持按 `usdToCnyRate` 离线换算人民币 |
| **权限模式（`⏵⏵ YOLO`）** | MCP `StatuslineState`（`thread.approval` + `thread.permissions`）/ Rollout `turn_context` 与 `thread_settings_applied` / SQLite `threads` | **Exact** | 紧跟模型胶囊右侧前置高亮（`⏵⏵ YOLO` 红、`⏵ Full Access` / `⏵ Auto-approve` 黄、`Read Only` 灰），不增加行数且窄屏不截断；默认安全态（`on-request` + `workspace-write`）静默隐藏 |
| **`! Approval` 审批提示** | 可选 `PermissionRequest` Hook | **Hooks-Only** | `PostToolUse` / `Stop` / `Interrupt` / `SessionEnd` 自动清除防卡死 |

</details>

## 安装与升级

运行前需要 **Node.js `^22.20.0 || >=24.0.0`**（支持 macOS、Linux、Windows），无需本地克隆或构建。

### 首次安装（官方 Codex Plugin，推荐）

```bash
codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist
codex plugin add codex-hud@codex-hud
```

在 Codex CLI（`>= 0.171.0`）中激活：

1. 执行 `/experimental` 开启 **Custom status line**。
2. 执行 `/statusline` -> **Choose a status line provider** -> 选择 **Codex HUD**。

### 升级到最新版

重复运行 `codex plugin marketplace add` 仅会提示已添加（`Marketplace codex-hud is already added`），**不会**拉取 `plugin-dist` 的最新提交。升级请执行：

```bash
# 1. 拉取远端最新预构建的 plugin-dist 快照（关键步骤）
codex plugin marketplace upgrade codex-hud

# 2. 刷新已安装插件缓存
codex plugin add codex-hud@codex-hud
```

若第 2 步提示插件已安装而未刷新缓存版本，先移除旧缓存再重新安装：

```bash
codex plugin remove codex-hud@codex-hud
codex plugin add codex-hud@codex-hud
```

完成后**重启 Codex CLI**，让旧版本的 MCP 子进程退出并拉起最新版（如果执行过 `remove`，进 Codex 后通过 `/statusline` 重新选中 **Codex HUD**）。

<details>
<summary><strong>进阶选项：源码构建与独立 MCP 注册、可选异步 Hook、健康诊断</strong></summary>

```bash
# 方式二：从源码或 GitHub Release 压缩包（codex-hud-vX.Y.Z-plugin.tar.gz）独立安装
git clone https://github.com/ifelseboyxx/codex-hud.git && cd codex-hud
pnpm install --frozen-lockfile && pnpm build

# 通过官方 Codex CLI 注册全局 MCP Statusline Provider（绝不手动改写宿主 TOML）
node dist/cli.mjs setup --register
node dist/cli.mjs setup --check
# 或直接注册：codex mcp add codex-hud -- node /path/to/codex-hud/dist/mcp-statusline.mjs

# 可选：尾部追加异步生命周期 Hook（获得即时 `! Approval` 与亚 5ms 工具状态更新）
codex-hud wire             # 严格尾部追加 async:true Hook 至 ~/.codex/hooks.json
codex-hud wire --status    # 查看已接入事件与保留的其他 Hook
```

执行 `codex-hud wire` 后，请在 Codex CLI 中打开 `/hooks` 审核并批准新增的 Hook。`codex-hud` 严禁使用 `--dangerously-bypass-hook-trust`。

```bash
# 运行隔离只读环境、宿主契约与目录权限自检
codex-hud doctor
codex-hud doctor --json
```

</details>

## 溢出检视

需要查看完整工具目标、全部已加载 Skills（含未调用项）、全部已挂载 MCP 服务或子代理详情时，可以通过以下三条通道无损检视：

- **实时看板与交互弹层（`S4`）** — `codex-hud watch` 启动分屏监控看板；`codex-hud -p` 打开备用屏交互弹层（`Tab` / `1-5` 切页签，`j`/`k` 滚动，`r` 刷新，`q` 退出）。
- **OSC 8 超链接快照（`S5`）** — 为 `codex-hud bar` 传入 `--snapshot-link`（或执行 `codex-hud snapshot --markdown --write`），按去墙钟 `contentDigest` 惰性写入 Hud Home 缓存下的 `0o600` Markdown 报告。
- **对话内 MCP 摘要工具（`codex_hud_statusline`）** — 直接调用只读 MCP 工具 `codex_hud_statusline`，返回不受终端列宽裁剪的有界多行纯文本摘要（每类最多 12 项）。

```bash
# 实时伴随监控看板（全版本 Codex CLI 适用，无需开启实验特性）
codex-hud watch
codex-hud watch --preset full --interval 1000

# 交互式弹窗检查器与会话列表
codex-hud -p
codex-hud snapshot --sessions
codex-hud snapshot --thread <会话ID> --markdown --write

# 单帧 ANSI 状态栏、tmux 状态字符串与终端快捷键模板
codex-hud bar --preset full --snapshot-link
codex-hud tmux                                # 默认 supplement 预设（强制 # -> ## 转义）
codex-hud snapshot --keybindings              # 输出 tmux / Zellij / 分屏终端快捷键模板
```

## 配置与自定义

所有用户配置均存放在 `Codex Home` 之外的私有 **Hud Home**：`~/.config/codex-hud/hud-config.json`（支持 `XDG_CONFIG_HOME`；Windows 下为 `%APPDATA%\codex-hud\hud-config.json`）。

```bash
# 离线确定性预览不同预设、端面与终端宽度下的布局
codex-hud preview --preset full
codex-hud preview --all
codex-hud preview --surface uitree --preset compact
codex-hud preview --width 76

# 启动双层交互式 TUI 配置器（第 1 层预设与实时预览，第 2 层行/片段与参数编辑）
codex-hud configure -i

# 查看当前生效配置或列出全部配置键
codex-hud configure --show
codex-hud configure --fields

# 切换预设或修改单项配置（--set 可重复传入）
codex-hud configure --preset compact
codex-hud configure --set lines=identity,usage,activity --set segments=model,git,duration,perf,badges,context,quota
codex-hud configure --set costCurrency=cny --set usdToCnyRate=7.25
codex-hud configure --set narrowBreakpoint=90 --set maxItemsPerLine=6

# 重置为默认 full 配置
codex-hud configure --reset
```

<details>
<summary><strong>全部配置项一览</strong></summary>

| 配置键 | 类型 / 取值 | 默认值 | 说明 |
| :--- | :--- | :---: | :--- |
| `preset` | `full` \| `compact` \| `agents` \| `minimal` \| `zen` \| `supplement` | `full` | 基础布局预设，用于初始化 `lines` 与 `segments`。 |
| `lines` | `identity`、`usage`、`activity`、`tools`、`skills`、`mcps`、`agents` 的有序列表 | `full` 行序列 | 启用的行模块与渲染顺序；宽度低于 `narrowBreakpoint` 时自动收束为前 3 行。 |
| `segments` | `model`、`git`、`duration`、`perf`、`badges`、`context`、`quota`、`cost` 的有序列表 | 全部开启 | 控制 `identity` 与 `usage` 中的行内片段开关。 |
| `colorMode` | `auto` \| `truecolor` \| `ansi16` \| `none` | `auto` | 终端色彩模式（自动遵循 `NO_COLOR` 与 `TERM=dumb`）。 |
| `showTitle` | `boolean` | `true` | 是否在检查器与 Markdown 快照中显示净化后的会话标题。 |
| `osc8Links` | `boolean` | `true` | 是否在外置 ANSI 终端输出 OSC 8 可点击文件链接（SSH / `NO_COLOR` 下自动关闭）。 |
| `costCurrency` | `usd` \| `cny` | `usd` | 宿主上报 USD 会话费用的显示币种。 |
| `usdToCnyRate` | 数值 `0.01..1000` | `7.2` | `costCurrency` 为 `cny` 时使用的纯离线美元兑人民币汇率。 |
| `maxItemsPerLine` | 整数 `1..12` | `4` *(随预设)* | 活动摘要与伴随明细行触发 `(+N)` / `+N more` 折叠前单行最多显示的条目数。 |
| `narrowBreakpoint` | 整数 `40..160` | `80` | 触发窄屏紧凑布局的终端列宽阈值。 |
| `refreshMs` | 整数 `250..10000` | `1000` | `codex-hud watch` 模式的刷新间隔（毫秒）。 |
| `staleAfterSec` | 整数 `60..86400` | `1800` | 未刷新的配额快照被标记为陈旧的超时秒数。 |

</details>

## 卸载

移除插件前建议先切回官方内置状态栏并回收可选 Hook，避免 Codex 调用已删除的脚本路径。

### 推荐干净卸载步骤

```bash
# 1. 在 Codex CLI 内执行 `/statusline` 切回内置状态栏（或关闭 Custom status line）

# 2. 若曾执行过 `codex-hud wire`，按归属移除 Hook 并清理 Hud Home 缓存
codex-hud unwire
codex-hud clean --all

# 3. 卸载 Codex 插件（并按需移除插件市场源）
codex plugin remove codex-hud@codex-hud
codex plugin marketplace remove codex-hud
```

若是通过 `codex mcp add` 手动注册的独立 MCP 服务，执行 `codex-hud setup --remove`（内部调用 `codex mcp remove codex-hud`）即可卸载。

如需**零残留彻底清理**，额外删除私有 Hud Home 目录：

```bash
rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/codex-hud" "${XDG_CACHE_HOME:-$HOME/.cache}/codex-hud"
```

### 文件清理范围

| 路径 / 项目 | 默认卸载（`unwire` + `clean --all` + `plugin remove`） | 零残留清理 |
| :--- | :---: | :---: |
| Codex 插件缓存与市场源（`codex-hud@codex-hud`） | 清理 | 清理 |
| `~/.codex/hooks.json` 中归属本安装的 Hook（仅曾执行 `wire` 时存在） | 清理 *(完整保留用户其他 Hook)* | 清理 *(完整保留用户其他 Hook)* |
| `~/.cache/codex-hud/` 下的缓存、Hook 状态与快照 | 清理 | 清理 |
| `~/.config/codex-hud/hud-config.json` 用户配置 | 保留 | 清理 |
| `~/.codex/auth.json`、`config.toml`、会话记录与 SQLite 数据库 | 从未修改 | 从未修改 |

## 工作原理

`codex-hud` 将 Codex CLI 的实时 MCP `StatuslineState`（原生模式下）与严格只读的本地 Rollout 流、隔离 SQLite 快照副本、无锁 Git 状态及可选异步 Hook 状态融合，由单一纯函数 `SnapshotViewModel` 驱动全部 5 个渲染面，保证跨端面计数与顺序完全一致。

```text
 Codex MCP StatuslineState (<20 ms) ──┐
 本地 Rollout + 隔离 SQLite 副本    ──┼──> 共享采集与 SnapshotViewModel ──> S1 MCP UiTree / S2 ANSI / S3 tmux / S4 检查器 / S5 Markdown
 无锁 Git + 可选异步 Hooks          ──┘                                     （对 Codex Home 严格只读）
```

| 端面 | 入口 / 命令 | 呈现方式 |
| :--- | :--- | :--- |
| **`S1` 原生 MCP `UiTree`** | `codex-hud-mcp` / `codex-hud mcp-statusline` | Stdio JSON-RPC 2.0 `ui://codex-hud/footer`（`<20ms` 纯内存直出，自动适配 v1/v2） |
| **`S2` 外置 ANSI 状态栏** | `codex-hud bar` | 单帧或 `--single-line` ANSI 输出，支持 `--snapshot-link` |
| **`S3` tmux 状态栏** | `codex-hud tmux` | 单行 `status-right` 输出，全量外源字段强制 `# -> ##` 转义 |
| **`S4` Watch 与弹层检查器** | `codex-hud watch` / `codex-hud -p` | 实时多页签终端看板与备用屏交互弹层 |
| **`S5` OSC 8 Markdown 快照** | `codex-hud snapshot --markdown --write` | 写入 Hud Home 缓存的 `0o600` 摘要门控 Markdown 文件 |

更详细的分层契约与宿主协议参见 [docs/architecture.md](docs/architecture.md) 与 [docs/host-contracts.md](docs/host-contracts.md)。

## 安全与可靠性

完整威胁模型见 [SECURITY.md](SECURITY.md)。每次提交与发布均受 `pnpm verify` 下的 **14 项机器门禁**守卫：

- **零凭据与零网络** — 全量 `src/` 静态 AST 封禁所有网络模块、`fetch`、`WebSocket`、系统钥匙串命令，以及 `auth.json`、`config.toml`、`shell_snapshots`、`.codex-global-state.json` 与 `app-server`/`ipc` socket
- **零运行时依赖** — 构建为独立无外部依赖的 ESM/类型产物（`dist/cli.mjs`、`dist/mcp-statusline.mjs`、`dist/index.mjs`、`dist/index.d.mts`），仅使用 Node.js 标准库；`main` 分支永不提交 `dist/`（[ADR-0001](docs/adr/0001-keep-dist-off-main-use-plugin-dist.md)）
- **Codex Home 热路径严格只读** — 所有自有状态集中写入 `0o700`/`0o600` 私有 **Hud Home**；受限 `state_<N>.sqlite`（`<= 32 MiB`）严格通过隔离 `/tmp` `0o700` 快照拷贝读取（兼容 WAL 与 `DELETE` `-journal`），绝不在 `~/.codex/` 遗留 `-shm`/`-wal`
- **防注入、隐私投影与 `#62629` 免疫** — 外源文本统一剥离 ANSI/OSC/C0/C1/双向控制符（`sanitizeTerminalText`），tmux 强制转义 `# -> ##`，解析边界流式丢弃原始 prompt 与工具载荷，`UiTree` 严守 `serde(deny_unknown_fields)` 与硬上限，`resources/read` 异常自动降级永不返回 JSON-RPC error

## 开发与验证

```bash
pnpm install --frozen-lockfile
pnpm check:fast          # 快速代码检查、格式校验与 14 项架构/安全门禁
pnpm verify              # 全量检查、类型校验、门禁、构建、产物核验与测试套件
pnpm preview:svg         # 重新生成确定性的 assets/preview.svg
pnpm release verify-tag v0.3.0
```

`pnpm verify` 依次执行 `oxlint --type-aware --deny-warnings`、`oxfmt --check`、`tsc --noEmit`、`scripts/validate-all.mts`（14 项结构与安全 AST 门禁）、Vite 8 + Rolldown 构建、`dist:check` 以及隔离环境的 `node --test` 套件（零警告门禁）。

如需在不触碰日常 Codex 环境的前提下隔离演练，可设置 `CODEX_HOME=<临时目录>/.codex`、`XDG_CONFIG_HOME=<临时目录>/config` 与 `XDG_CACHE_HOME=<临时目录>/cache`。

更多规范见 [docs/architecture.md](docs/architecture.md)、[docs/host-contracts.md](docs/host-contracts.md)、[CODING_STANDARDS.md](CODING_STANDARDS.md)、[CONTRIBUTING.md](CONTRIBUTING.md) 与 [RELEASING.md](RELEASING.md)。

## 许可证

[MIT](LICENSE)。

## Star 历史

<a href="https://star-history.com/#ifelseboyxx/codex-hud&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date" />
  </picture>
</a>
