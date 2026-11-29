# codex-hud

[English](README.md)

面向 OpenAI Codex CLI 的**零凭据**实时终端 HUD 与官方原生 MCP **Statusline Provider**（支持 `codex-cli >= 0.171.0` 原生底栏内嵌，并提供覆盖全版本的零实验特性外置伴随视图）。

![codex-hud 预览图](assets/preview.svg)

## 核心特性

Codex CLI 内置 `[tui] status_line` 虽已支持自动换行，但缺少 5h/7d 配额本地重置时间、Prompt Cache 命中率与骤降异常告警、上轮精确 TTFT、可见文本解码速率（`tok/s`）、进行中/已完成 Tools/Skills/MCP/Subagents 以及 Git 工作区脏状态统计。`codex-hud` 主干严格对齐 Codex CLI 原生状态栏顺序（`model -> git -> context -> 5h -> 7d -> cost`），并将增强遥测（`perf`、`badges`、`activity`）顺次衔接在后。

`codex-hud` 以单一纯函数 `SnapshotViewModel` 驱动 **5 个数值完全一致的渲染面**，同时坚守**零二进制补丁、零 PTY 劫持、零凭据接触、零网络外发、零外部运行时依赖**：

1. **原生 MCP Statusline Provider（`S1`）**：轻启动 stdio MCP 服务（`codex-hud-mcp`，冷启动 `<200ms`，热读取纯内存直出 `<20ms`，异常自动降级永不返 JSON-RPC error，彻底免疫 `#62629` 超时停询）。`0.171–0.172` 使用 `row`/`text`/`link` 基线，`cli_version >= 0.174.0` 自动启用 `col`/`badge` 多行原语。
2. **外置 ANSI 状态栏（`S2`）**：`codex-hud bar`，适配任意终端提示符或分屏底栏。
3. **tmux 状态栏（`S3`）**：`codex-hud tmux`，全量外源字段强制 `# -> ##` 转义防格式/命令注入。
4. **Watch 看板与交互式弹窗检查器（`S4`）**：`codex-hud watch` 与 `codex-hud -p`，查看未截断的完整 Activity Snapshot。
5. **OSC 8 Markdown 快照（`S5`）**：`codex-hud snapshot --markdown --write`，按去墙钟 `contentDigest` 惰性写入 Hud Home `0o600` 私有快照。

### 与官方内置底栏及 `yetone/magpie` 的共存

- **原生 MCP 模式**：接管 Codex TUI 底栏，使用完整预设（`full` / `compact` / `agents` / `minimal` / `zen`）。
- **外置伴随模式**：默认启用 **`supplement` 预设**（仅展示官方底栏缺失的 Git 脏计数、带本地重置时间的 5h/7d 配额、Cache%/TTFT/`tok/s`、告警徽章以及 Tools/Skills/MCP/Subagents），避免重复刷屏。由于 Codex 同一时刻仅允许 1 个 `status_line_provider`，`yetone/magpie` 用户既可在 `/statusline` 切至 `codex-hud`，也可保留 `magpie` 在底栏并同时运行 `codex-hud watch` / `tmux` / `-p` 零冲突互补。

## 快速开始

需要 Node.js `^22.20.0 || >=24.0.0`。

### 方式一：官方 Codex Plugin 零构建安装（推荐）

```bash
codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist
codex plugin add codex-hud@codex-hud
```

在 Codex CLI（`>= 0.171.0`）中激活：

1. 执行 `/experimental` 开启 **Custom status line**。
2. 执行 `/statusline` -> **Choose a status line provider** -> 选择 **Codex HUD**。

### 方式二：通过 `npm` 安装并注册原生 MCP

```bash
npm i -g codex-hud

# 通过官方 Codex CLI 注册全局 MCP（绝不直接修改宿主 TOML 配置）
codex mcp add codex-hud -- codex-hud-mcp
# 或直接运行：codex-hud setup --register
```

### 方式三：零实验特性伴随模式（全版本 Codex CLI 可用）

```bash
codex-hud watch                  # 分屏实时监控看板
codex-hud tmux                   # tmux status-right 状态字符串（默认 supplement 预设）
codex-hud bar --preset full      # 单帧 ANSI 状态栏
codex-hud -p                     # 交互式弹窗检查器
codex-hud snapshot --keybindings # 输出 tmux / Zellij / 终端快捷键模板
```

### 可选异步生命周期 Hook（即时 `! Approval` 与亚 5ms 工具态）

```bash
codex-hud wire      # 严格尾部追加 async:true Hook 至 ~/.codex/hooks.json（保留既有信任索引）
codex-hud unwire    # 仅移除归属当前安装的条目，完整保留用户其他 Hook
```

执行 `codex-hud wire` 后，请在 Codex CLI 中打开 `/hooks` 审核并批准新增的 Hook。`codex-hud` 严禁使用 `--dangerously-bypass-hook-trust`。

## 预设一览

| 预设 | 默认场景 | 包含行模块 | 特点 |
| :--- | :--- | :--- | :--- |
| `full` | 原生 MCP / 宽屏 | `identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents` | 完整遥测与活动明细 |
| `compact` | 中等宽度终端 | `identity`, `usage`, `activity` | 紧凑摘要行（身份、用量/遥测与活动） |
| `agents` | 多智能体协作 | `identity`, `usage`, `agents`, `tools`, `mcps` | 突出子代理与工具调用 |
| `minimal` | 窄屏终端 | `identity`, `usage` | 仅模型、上下文、配额与告警徽章 |
| `zen` | 极简专注 | `usage` | 仅上下文与配额 |
| `supplement` | 外置模式默认 | `identity`(git), `usage`(quota/perf/badges), `activity`, `tools`, `skills`, `mcps`, `agents` | 仅补充官方底栏缺失指标 |

## 指标保真度与诚实降级

| 指标 | 主数据源 | 保真度 | 降级策略 |
| :--- | :--- | :---: | :--- |
| **5h / 7d 剩余与重置时间** | MCP `StatuslineState` / Rollout `token_count`（`limit_id="codex"`） | **Exact** | 按本地时区显示 `(resets HH:MM)` / `(resets MM-DD HH:MM)`，已过期显示 `(reset)`；首轮前跨最新 rollout 回退并标陈旧；API Key 无窗口时自动隐藏 |
| **Context 占用与压缩** | MCP `StatuslineState` / Rollout `token_usage_record` + `token_count` | **Exact** | 屏蔽 `compacted` 后 `input_tokens = 0` 哨兵帧，杜绝 `0%` 闪烁 |
| **分类 Context Breakdown** | Codex 本地协议未拆分 | **Unavailable** | 诚实省略，绝不虚构分类占比 |
| **Cache% 与异常告警** | Rollout 单轮用量（MCP 累计值仅作冷启动回退） | **Exact** | 仅在同模型连续 `>=10k` 输入且 5 分钟内跌幅 `>25pp` 时告警；跨压缩与累计值不触发 |
| **上轮 TTFT** | Rollout `task_complete.time_to_first_token_ms` | **Exact（上轮）** | 测至首个非 reasoning 输出 token；不提供盘中流式 TTFT |
| **解码速率（`tok/s`）** | Rollout `item_completed(AgentMessage)` | **Approx（可见文本）** | 强制 `dur_ms >= 200 && tokens >= 16` 屏蔽 1ms flush 极值 |
| **Tools / MCPs / Skills / Agents** | Rollout 流式事件 + 可选异步 Hook | **Exact**（显式 `$skill`）/ **Approx**（隐式读 `SKILL.md`） | 严禁仅凭 `thread_spawn_edges.status = 'open'` 误判运行中 |
| **费用（Cost / Credits）** | 仅 MCP `StatuslineState.thread.usage.cost` | **Exact（宿主上报）** | 无内置静态价目表；支持按 `usdToCnyRate` 离线换算人民币 |
| **`! Approval` 审批提示** | 可选 `PermissionRequest` Hook | **Hooks-Only** | `PostToolUse` / `Stop` / `Interrupt` / `SessionEnd` 自动清除防卡死 |

## 安全承诺

详见 [SECURITY.md](SECURITY.md)。全仓库由 `pnpm verify` 下的 14 项机器门禁持续守卫：

- **零凭据与零网络**：全量 `src/` 静态 AST 封禁所有网络模块、`fetch`、`WebSocket`、系统钥匙串命令，以及 `auth.json`、`config.toml`、`shell_snapshots`、`app-server`/`ipc` socket。
- **Codex Home 热路径零写入**：所有配置、缓存、锁与快照均保存在 `~/.codex/` 之外的私有 **Hud Home**（`0o700` 目录 / `0o600` 文件）；受限 `state_<N>.sqlite`（`<= 32 MiB`）仅通过隔离 `/tmp` `0o700` 快照拷贝读取（兼容 WAL 与 `DELETE` `-journal`），绝不在宿主目录遗留 `-shm`/`-wal`。
- **边界隐私投影**：原始 prompt、`tool_input`、`tool_response`、文件 diff 与助手正文在解析边界流式丢弃，绝不落盘或输出。

## 常用命令

```bash
codex-hud mcp-statusline      # 启动原生 stdio MCP Statusline Provider
codex-hud watch [options]     # 实时分屏伴随监控看板
codex-hud bar [options]       # 单帧 ANSI 状态栏
codex-hud tmux [options]      # tmux 专属转义状态栏（# -> ##）
codex-hud snapshot [options]  # 完整活动快照、--sessions、--markdown --write、--keybindings 或 -p 弹窗
codex-hud preview [options]   # 离线确定性预览（--preset、--all、--surface）
codex-hud configure [options] # --show、--preset、--set k=v、--reset、--fields、-i 交互配置
codex-hud setup [options]     # 官方 `codex mcp add/remove/list` 注册助手与插件安装指引
codex-hud wire / unwire       # 尾部追加或按归属安全移除可选异步 Hook（--status）
codex-hud doctor [--json]     # 隔离只读环境、宿主契约与权限自检
codex-hud clean [--all]       # 清理 Hud Home 过期或全部自有缓存快照
```

## 本地开发

```bash
pnpm install --frozen-lockfile
pnpm verify
```

架构与规范文档参见 [docs/architecture.md](docs/architecture.md)、[docs/host-contracts.md](docs/host-contracts.md)、[CODING_STANDARDS.md](CODING_STANDARDS.md) 与 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 开源许可

[MIT](LICENSE)
