<div align="center">

<img src="assets/logo.png" width="84" alt="codex-hud logo">

# codex-hud

**A zero-credential live terminal HUD and native MCP Statusline Provider for OpenAI Codex CLI.**<br>
Live model capsule, folder + Git status, session duration (`◷`), decode `token/s` / TTFT / Cache%, 10-cell Context bar, 5h/7d quota countdown + depletion pace (`~0% ETA`), and active skills, external MCP servers &amp; subagents — zero network, zero runtime dependencies.

This is the native statusline HUD for OpenAI Codex CLI. It installs through the official Codex plugin marketplace, uses zero credentials and zero runtime network calls, and is not a Claude Code plugin.

[![CI](https://github.com/ifelseboyxx/codex-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/ifelseboyxx/codex-hud/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: macOS · Linux · Windows](https://img.shields.io/badge/platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-lightgrey.svg)
![Node ^22.20 || >=24](https://img.shields.io/badge/node-%5E22.20%20%7C%7C%20%3E%3D24-brightgreen.svg)
![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-22D3EE)
[![Stars](https://img.shields.io/github/stars/ifelseboyxx/codex-hud)](https://github.com/ifelseboyxx/codex-hud/stargazers)

[Install & Upgrade](#install--upgrade) · [What you see](#what-you-see) · [Overflow inspector](#overflow-inspector) · [Configure](#configure) · [Uninstall](#uninstall) · [简体中文](README.zh-CN.md)

<img src="assets/preview.svg" width="100%" alt="Codex HUD showing the model, Git changes, context, quota windows and two dispatched agents in the native footer">
<br>
<sub>Live <code>full</code> preset and <code>tmux --preset supplement</code> bar: identity &amp; performance telemetry, 10-cell Context bar, 5h/7d quota pace, and active tools/skills/MCPs/agents</sub>

</div>

## Why

Codex CLI's built-in `[tui] status_line` wraps cleanly, but omits workspace + Git dirty/stash indicators, session elapsed duration (`◷`), decode throughput (`token/s`), last-turn TTFT, single-request prompt-cache hit rate and anomaly alerts, visual 10-cell Context progress bars, 5h/7d quota countdowns with depletion pace (`~0% ETA`), and which tools, skills, MCP servers, or subagents are active in the current session.

`codex-hud` organizes metrics into clean semantic rows (`[Model] │ folder git:(...) │ ◷ duration │ token/s · TTFT · Cache%` followed by `Context █░░░░░░░░░ % │ 5h | 7d` and invoked activity) — powered by one pure `SnapshotViewModel` across **5 parity surfaces**, with **zero binary patching, zero PTY wrapping, zero credential contact, zero network calls, and zero external runtime dependencies**.

### Coexistence with Official Footer & `yetone/magpie`

- **Native MCP mode (`codex-cli >= 0.171.0`)**: Replaces the Codex TUI footer with structured multi-row presets (`full`, `compact`, `agents`, `minimal`, `zen`), strictly bounded to Codex's 4-row footer ceiling. Baseline `0.171–0.173` renders true multi-line rows via v1 `text` `\n` line breaks; `cli_version >= 0.174.0` additionally unlocks v2 `col`/`badge` primitives automatically.
- **Companion mode (all Codex versions)**: Defaults to the **`supplement`** preset (showing only metrics absent from the built-in Codex footer). Because Codex permits one active `status_line_provider`, `yetone/magpie` users can either switch to `codex-hud` in `/statusline` or keep `magpie` in the TUI footer while running `codex-hud watch`, `tmux`, or `-p` side by side with zero conflict.

## What you see

In native Codex CLI (`S1`, `full` preset — compact 2–3 semantic rows on both `0.171–0.173` and `>= 0.174.0`, fitting within Codex's typical 3-row footer cap without pushing skills/MCPs onto a clipped 4th row; host height/width limits still apply on very small terminals), identity & performance sit up front, followed by the 10-cell Context bar + 5h/7d quota countdown/ETA, and row 3 highlighting active skills, mounted/active external MCP servers (excluding Codex built-in pseudo-MCPs), and subagents (collapsing cleanly to 2 rows when idle):

```text
[gpt-5.3-codex ◕ high · Fast] │ codex-hud git:(main ↑1) 6f +503 -149 │ ◷ 15m │ 52.4 token/s · TTFT 2.5s · Cache 98% │ [cmp:1]
Context ███░░░░░░░ 34% (162k/475k) │ 5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h) │ cost $0.42
◐ MCPs (3): ◐ context7, github, sqlite │ ◐ Agents (1/2): ◐ security_audit, ✓ test_runner │ ✓ Skills (2): codebase-design ×2, tdd
```

In companion ANSI mode (`codex-hud bar --preset full`), per-item detail lines expand cleanly underneath:

```text
[gpt-5.3-codex ◕ high · Fast] │ codex-hud git:(main ↑1) 6f +503 -149 │ ◷ 15m │ 52.4 token/s · TTFT 2.5s · Cache 98% │ [cmp:1]
Context ███░░░░░░░ 34% (162k/475k) │ 5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h) │ cost $0.42
◐ MCPs (3) │ ◐ Agents (1/2) │ ✓ Skills (2)
◐ exec(pnpm verify) | ✓ apply_patch(src/domain/quota.ts) 300ms | ✓ exec(src/render/ansi.ts) 800ms
Skills (4): $codebase-design ×2, $tdd, codex-hud, security-and-hardening
MCPs (3): ◐ context7:query-docs | ✓ github:get_pr | ○ sqlite
Agents: ◐ security_audit:reviewer (gpt-5.3-codex) | ✓ test_runner:verifier (gpt-5.3-codex)
```

- **Identity & Telemetry (`identity`)** — bracketed model capsule with effort-tier glyph (`◔ low` / `◑ medium` / `◕ high` / `● xhigh` / `✦ max`) and `Fast` tier, front-loaded non-default permissions indicator (`⏵⏵ YOLO` / `⏵ Full Access` / `⏵ Auto-approve` / `Read Only`, silent in default safe mode), workspace folder + non-locking Git status (`codex-hud git:(main ↑1) 6f +503 -149` with conflict `=N` when present, upstream `↑↓`, deduplicated changed file count `Nf`, and in wide layouts `+N -M` line counts including bounded untracked text files; degrades to `git:(branch) Nf` in narrow layouts), elapsed session duration (`◷ 15m`, `◷ 10h 35m`), decode speed (`52.4 token/s`), last-turn `TTFT`, single-request `Cache%` (with `!` anomaly alert), and alert badges (`[! Approval]`, `[cmp:N]`, `[! Cache -Npp]`)
- **Usage (`usage`)** — color-coded 10-cell `Context █░░░░░░░░░ 34% (162k/475k)` budget bar, `5h` and `7d` remaining quotas with reset countdown and depletion pace ETA (`5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h)`, `(reset)` when expired, omitting parentheses at `100%`), and host-reported session cost (with offline USD/CNY conversion)
- **Activity Summary (`activity`)** — single-row extension summary on row 3 (`✓ Skills (2)`, `◐ MCPs (3)`, `◐ Agents (1/2)`) with left-aligned status icons (`◐` running, `✗` failed, `✓` loaded/completed) ordered by live attention weight (`running+failed -> running -> failed -> Skills -> MCPs -> Agents`) and bounded by `maxItemsPerLine`. Shows session-invoked skills (explicit `$skill` and successful `SKILL.md` reads including `rtk read`) and mounted/active external MCP servers (filtering Codex built-in namespaces `codex_apps`/`codex_tui`/`codex_hud`/`node_repl`/`cua_repl`); built-in tool call logs remain available in companion `tools`, `agents` preset (native/tmux when `activity` is omitted), `watch`, `-p`, and Markdown snapshots
- **Detail Lines (`tools`, `skills`, `mcps`, `agents`)** — width-packed per-target tool calls, explicit (`$`) / implicit (`~`) / loaded skills, mounted (`○`) and active (`◐`/`✓`/`✗`) MCP calls, and subagent states with clickable OSC 8 `+N more` links in companion ANSI views

### Dispatched agents

When your Codex session starts a tool that dispatches coding agents and writes [Agent Progress v1](docs/host-contracts.md#5-agent-progress-v1-dispatched-agent-jobs) files, `codex-hud` shows up to 3 of them live, under every preset and with nothing to configure. The native footer shows them in place of the activity row, on one shared row when there are several, and `codex-hud bar` adds them. Runs started by another client or another Codex window stay out. `codex-hud bar` can tell windows apart only when it knows the thread, from `--thread`, `CODEX_HUD_THREAD_ID` or the tmux pane, and otherwise lists every Codex run of the project. `codex-hud watch` lists the runs of all clients and names who started each one. The rows disappear 30 seconds after the dispatch finishes.

```text
◐ Gemini Rewrite intro 03:42 · run pnpm test · 17 steps · 4s ago
◌ Kimi Check facts 02:10 · read SOURCES.md · quiet 1m35s
```

### Presets

| Preset | Default Use | Included Lines (`lines`) | Inline Segments (`segments`) | Highlight |
| :--- | :--- | :--- | :--- | :--- |
| `full` *(default)* | Native MCP / wide pane | `identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents` | All enabled | Complete telemetry and activity |
| `compact` | Medium pane | `identity`, `usage`, `activity` | All enabled | Compact 3-row summary with inline invoked skills, external MCPs, and subagents |
| `agents` | Multi-agent workflows | `identity`, `usage`, `agents`, `tools`, `mcps` | `model`, `git`, `duration`, `perf`, `badges`, `context`, `quota` | Subagents, tools, and MCP calls first |
| `minimal` | Small terminal | `identity`, `usage` | `model`, `duration`, `badges`, `context`, `quota` | Core model, duration, context, quota, and alerts |
| `zen` | Distraction-free | `usage` | `context`, `quota` | Context and quota only (skips Git & Hooks collectors) |
| `supplement` | External companion default | `identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents` | `git`, `duration`, `perf`, `badges`, `quota` | Only metrics absent from built-in Codex footer |

<details>
<summary><strong>Metric fidelity &amp; honest degradation</strong></summary>

| Metric | Primary Source | Fidelity | Degradation Policy |
| :--- | :--- | :---: | :--- |
| **5h / 7d Quota & Pace ETA** | MCP `StatuslineState` / Rollout `token_count` (`limit_id="codex"`) | **Exact** (remaining & countdown) / **Forecast** (`~0% ETA`) | Shows countdown (`3h51m`, `4d7h`), appends `· ~0% ETA` when projected burn exceeds `1.05x` (settling guard prevents early-window spikes), shows `(reset)` when expired, omits parens at `100%`; auto-hidden on API-key plans |
| **Session Duration (`◷`)** | Rollout header `session_meta.timestamp` (fallback: rollout filename / SQLite `created_at` / MCP first-seen) | **Exact** | Extracted from the already-read 4 KiB rollout prefix (zero extra disk I/O even on `>4 MiB` rollouts) |
| **Context Budget & Compaction** | MCP `StatuslineState` / Rollout `token_usage_record` + `token_count` | **Exact** | Suppresses post-`compacted` `input_tokens = 0` sentinel frame to prevent `0%` flicker |
| **Categorical Context Breakdown** | Not exposed locally by Codex CLI | **Unavailable** | Honestly omitted rather than fabricated |
| **Prompt Cache% & Cache Anomaly** | Rollout single-request usage (MCP cumulative fallback only) | **Exact** | Flags `>25pp` drop on consecutive `>=10k`-token same-model turns within 5m; ignores compaction and cumulative fallback |
| **Last-Turn TTFT** | Rollout `task_complete.time_to_first_token_ms` | **Exact (last turn)** | Measures to first non-reasoning output token; live mid-turn streaming TTFT is omitted |
| **Decode Speed (`token/s`)** | Rollout `item_completed(AgentMessage)` | **Approx (visible text)** | Guarded by `dur_ms >= 200 && tokens >= 16` against buffered flush spikes |
| **Tools / MCPs / Skills / Subagents** | Rollout streaming events + optional async Hooks | **Exact** (explicit `$skill`) / **Approx** (implicit `SKILL.md` read) | Never treats `thread_spawn_edges.status = 'open'` alone as running |
| **Session Cost / Credits** | MCP `StatuslineState.thread.usage.cost` only | **Exact (host-reported)** | No built-in pricing table; supports offline USD/CNY display via `usdToCnyRate` |
| **Permissions Mode (`⏵⏵ YOLO`)** | MCP `StatuslineState` (`thread.approval` + `thread.permissions`) / Rollout `turn_context` & `thread_settings_applied` / SQLite `threads` | **Exact** | Front-loaded right after Model (`⏵⏵ YOLO` red, `⏵ Full Access` / `⏵ Auto-approve` yellow, `Read Only` muted) with zero extra rows; silent in default safe mode (`on-request` + `workspace-write`) |
| **`! Approval` Badge** | Optional `PermissionRequest` Hook | **Hooks-Only** | Cleared on `PostToolUse`, `Stop`, `Interrupt`, and `SessionEnd` |

</details>

## Install & Upgrade

Requires **Node.js `^22.20.0 || >=24.0.0`** on macOS, Linux, or Windows. Zero build step required.

### First-Time Install (Official Codex Plugin — Recommended)

```bash
codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist
codex plugin add codex-hud@codex-hud
```

Then activate inside Codex CLI (`>= 0.171.0`):

1. Run `/experimental` and enable **Custom status line**.
2. Run `/statusline` -> **Choose a status line provider** -> **Codex HUD**.

### Upgrade to the Latest Release

Re-running `codex plugin marketplace add` only checks registration (`Marketplace codex-hud is already added`) and does **not** pull new commits from `plugin-dist`. To upgrade an existing install:

```bash
# 1. Pull the latest prebuilt plugin-dist snapshot
codex plugin marketplace upgrade codex-hud

# 2. Refresh the installed plugin cache
codex plugin add codex-hud@codex-hud
```

If step 2 reports the plugin is already installed without refreshing the cached version, clear the plugin cache and reinstall:

```bash
codex plugin remove codex-hud@codex-hud
codex plugin add codex-hud@codex-hud
```

Then **restart Codex CLI** so the previous MCP child process exits and launches the updated version (if you ran `remove`, re-select **Codex HUD** in `/statusline`).

<details>
<summary><strong>Standalone CLI / MCP registration, optional async hooks, diagnostics &amp; source build</strong></summary>

```bash
# Option B: Install from source or a GitHub Release tarball (codex-hud-vX.Y.Z-plugin.tar.gz)
git clone https://github.com/ifelseboyxx/codex-hud.git && cd codex-hud
pnpm install --frozen-lockfile && pnpm build

# Register the native MCP Statusline Provider via official Codex CLI (zero manual TOML edits)
node dist/cli.mjs setup --register
node dist/cli.mjs setup --check
# Or register directly: codex mcp add codex-hud -- node /path/to/codex-hud/dist/mcp-statusline.mjs

# Optional: append async passive lifecycle hooks for instant `! Approval` and sub-5ms tool updates
codex-hud wire             # Strictly appends async:true hooks to ~/.codex/hooks.json
codex-hud wire --status    # Inspect wired events and preserved foreign hooks
```

After running `codex-hud wire`, open `/hooks` in Codex CLI to review and approve the newly appended hooks. `codex-hud` never uses `--dangerously-bypass-hook-trust`.

```bash
# Run isolated read-only environment, host contract, and permission diagnostics
codex-hud doctor
codex-hud doctor --json
```

</details>

## Overflow inspector

When you want to audit every tool target, full skill list (including unloaded skills), mounted MCP servers, or subagent states without truncating the footer, use any of three channels:

- **Watch dashboard & interactive popup (`S4`)** — `codex-hud watch` runs a live split-pane inspector; `codex-hud -p` opens an alt-screen popup (`Tab` / `1-5` switch tabs, `j`/`k` scroll, `r` refresh, `q` quit).
- **OSC 8 clickable snapshots (`S5`)** — pass `--snapshot-link` on `codex-hud bar` (or run `codex-hud snapshot --markdown --write`) to persist a `0o600` Markdown report inside Hud Home cache (written only when the wall-clock-free `contentDigest` changes).
- **In-chat MCP summary (`codex_hud_statusline`)** — calling the read-only `codex_hud_statusline` MCP tool returns a bounded multi-line plain-text summary (up to 12 items per category without horizontal column clipping).

```bash
# Live companion dashboard (all Codex versions, zero experimental flags)
codex-hud watch
codex-hud watch --preset full --interval 1000

# Interactive popup inspector & session listing
codex-hud -p
codex-hud snapshot --sessions
codex-hud snapshot --thread <id> --markdown --write

# Single-frame ANSI bar, tmux status-right string, and multiplexer keybindings
codex-hud bar --preset full --snapshot-link
codex-hud tmux                                # Defaults to supplement preset (# -> ## escaped)
codex-hud snapshot --keybindings              # Ready-to-paste tmux / Zellij / split-pane templates
```

## Configure

All user settings live outside `Codex Home` in **Hud Home**: `~/.config/codex-hud/hud-config.json` (respects `XDG_CONFIG_HOME`; `%APPDATA%\codex-hud\hud-config.json` on Windows).

```bash
# Deterministic offline previews across presets, surfaces, and widths
codex-hud preview --preset full
codex-hud preview --all
codex-hud preview --surface uitree --preset compact
codex-hud preview --width 76

# Launch interactive two-level TUI configurator (presets + live preview, then modules & options)
codex-hud configure -i

# Inspect effective configuration or list all schema keys
codex-hud configure --show
codex-hud configure --fields

# Switch preset or update individual keys (repeatable --set)
codex-hud configure --preset compact
codex-hud configure --set lines=identity,usage,activity --set segments=model,git,duration,perf,badges,context,quota
codex-hud configure --set costCurrency=cny --set usdToCnyRate=7.25
codex-hud configure --set narrowBreakpoint=90 --set maxItemsPerLine=6

# Reset to full defaults
codex-hud configure --reset
```

<details>
<summary><strong>All configuration options</strong></summary>

| Key | Type / Values | Default | Description |
| :--- | :--- | :---: | :--- |
| `preset` | `full` \| `compact` \| `agents` \| `minimal` \| `zen` \| `supplement` | `full` | Base layout preset used to seed `lines` and `segments`. |
| `lines` | Ordered list of `identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents` | `full` lines | Enabled HUD rows and rendering order; collapses to top 3 priority rows below `narrowBreakpoint`. |
| `segments` | Ordered list of `model`, `git`, `duration`, `perf`, `badges`, `context`, `quota`, `cost` | All enabled | Toggleable inline segments inside `identity` and `usage`. |
| `colorMode` | `auto` \| `truecolor` \| `ansi16` \| `none` | `auto` | Terminal color mode (respects `NO_COLOR` and `TERM=dumb`). |
| `showTitle` | `boolean` | `true` | Show sanitized session title in inspector and Markdown snapshots. |
| `osc8Links` | `boolean` | `true` | Emit clickable OSC 8 file links on supported external ANSI terminals (suppressed over SSH / `NO_COLOR`). |
| `costCurrency` | `usd` \| `cny` | `usd` | Display currency for host-reported USD session cost. |
| `usdToCnyRate` | number `0.01..1000` | `7.2` | Offline USD-to-CNY exchange rate used when `costCurrency` is `cny`. |
| `maxItemsPerLine` | integer `1..12` | `4` *(preset)* | Maximum items shown before `(+N)` / `+N more` overflow per activity or detail row. |
| `narrowBreakpoint` | integer `40..160` | `80` | Terminal width threshold below which compact narrow layout applies. |
| `refreshMs` | integer `250..10000` | `1000` | Refresh interval in milliseconds for `codex-hud watch`. |
| `staleAfterSec` | integer `60..86400` | `1800` | Seconds after which an unrefreshed quota snapshot is flagged stale. |

</details>

## Uninstall

Detach the statusline provider and any optional hooks before removing the plugin so Codex never invokes a missing binary.

### Recommended Clean Uninstall

```bash
# 1. Inside Codex CLI, switch `/statusline` back to the built-in status line (or disable Custom status line)

# 2. Remove optional hooks (if you ran `codex-hud wire`) and clear Hud Home caches
codex-hud unwire
codex-hud clean --all

# 3. Uninstall the Codex plugin (and optionally remove the marketplace source)
codex plugin remove codex-hud@codex-hud
codex plugin marketplace remove codex-hud
```

If you registered `codex-hud-mcp` manually instead of using the plugin, remove the MCP entry via `codex-hud setup --remove` (runs `codex mcp remove codex-hud`).

For **zero-residue purge**, also remove the private Hud Home directories:

```bash
rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/codex-hud" "${XDG_CACHE_HOME:-$HOME/.cache}/codex-hud"
```

### File footprint

| Location | Default uninstall (`unwire` + `clean --all` + `plugin remove`) | Zero-residue purge |
| :--- | :---: | :---: |
| Codex plugin cache & marketplace entry (`codex-hud@codex-hud`) | Removed | Removed |
| Owned hook groups in `~/.codex/hooks.json` (only if `wire` was run) | Removed *(foreign hooks preserved)* | Removed *(foreign hooks preserved)* |
| Owned cache, hook-state & snapshots in `~/.cache/codex-hud/` | Removed | Removed |
| User settings in `~/.config/codex-hud/hud-config.json` | Preserved | Removed |
| `~/.codex/auth.json`, `config.toml`, sessions & SQLite DBs | Never modified | Never modified |

## How it works

`codex-hud` combines Codex CLI's live MCP `StatuslineState` (when running natively) with strictly read-only local rollouts, isolated SQLite snapshot copies, non-locking Git status, and optional async hook state. One pure `SnapshotViewModel` drives all five surfaces so counts and ordering stay identical everywhere.

```text
 Codex MCP StatuslineState (<20 ms) ──┐
 Local rollouts + isolated SQLite   ──┼──> Shared collectors & SnapshotViewModel ──> S1 MCP UiTree / S2 ANSI / S3 tmux / S4 Inspector / S5 Markdown
 Non-locking Git + optional Hooks   ──┘                                              (strictly read-only on Codex Home)
```

| Surface | Entry / Command | Delivered via |
| :--- | :--- | :--- |
| **`S1` Native MCP `UiTree`** | `codex-hud-mcp` / `codex-hud mcp-statusline` | Stdio JSON-RPC 2.0 `ui://codex-hud/footer` (`<20ms` in-memory `resources/read`, v1/v2 auto-gated) |
| **`S2` External ANSI Bar** | `codex-hud bar` | Single-frame or `--single-line` ANSI output with optional `--snapshot-link` |
| **`S3` tmux Status Bar** | `codex-hud tmux` | Single-line `status-right` output with `# -> ##` format-injection escaping |
| **`S4` Watch & Popup Inspector** | `codex-hud watch` / `codex-hud -p` | Live tabbed terminal dashboard and alt-screen popup |
| **`S5` OSC 8 Markdown Snapshot** | `codex-hud snapshot --markdown --write` | Digest-gated `0o600` Markdown file in Hud Home cache |

More detail is in [docs/architecture.md](docs/architecture.md) and [docs/host-contracts.md](docs/host-contracts.md).

## Security and reliability

See [SECURITY.md](SECURITY.md) for the full threat model. Every commit and release is verified by **14 machine-enforced gates** in `pnpm verify`:

- **Zero credentials & zero network** — AST-enforced ban across all `src/` on network modules, `fetch`, `WebSocket`, OS keychain commands, `auth.json`, `config.toml`, `shell_snapshots`, `.codex-global-state.json`, and `app-server`/`ipc` sockets
- **Zero runtime dependencies** — bundled into standalone ESM/type entrypoints (`dist/cli.mjs`, `dist/mcp-statusline.mjs`, `dist/index.mjs`, `dist/index.d.mts`) using only Node.js built-ins; `main` never tracks `dist/` ([ADR-0001](docs/adr/0001-keep-dist-off-main-use-plugin-dist.md))
- **Strictly read-only `Codex Home` hot path** — all owned state lives in private `0o700`/`0o600` **Hud Home**; optional `state_<N>.sqlite` fallback (`<= 32 MiB`) runs strictly through isolated `/tmp` `0o700` copies (supporting WAL and `DELETE` `-journal` modes) so `-shm`/`-wal` sidecars are never created in `~/.codex/`
- **Injection defense, privacy projection & `#62629` resilience** — untrusted text is stripped of ANSI/OSC/C0/C1/bidi sequences (`sanitizeTerminalText`), tmux escapes `# -> ##`, raw prompts/tool payloads are dropped at parse boundaries, `UiTree` enforces strict `serde(deny_unknown_fields)` + decode caps, and `resources/read` degrades to valid fallback `UiTree` without JSON-RPC errors

## Development

```bash
pnpm install --frozen-lockfile
pnpm check:fast          # fast lint + format check + 14 architecture/security gates
pnpm verify              # full lint, format, typecheck, validate, build, dist:check, and test suite
pnpm preview:svg         # regenerate deterministic assets/preview.svg
pnpm release verify-tag v0.3.0
```

`pnpm verify` runs `oxlint --type-aware --deny-warnings`, `oxfmt --check`, `tsc --noEmit`, `scripts/validate-all.mts` (14 structural and security AST gates), Vite 8 + Rolldown build, `dist:check`, and isolated `node --test` suites with zero warnings.

To test against an isolated home directory without touching your live Codex setup, set `CODEX_HOME=<tmp>/.codex`, `XDG_CONFIG_HOME=<tmp>/config`, and `XDG_CACHE_HOME=<tmp>/cache`.

See [docs/architecture.md](docs/architecture.md), [docs/host-contracts.md](docs/host-contracts.md), [CODING_STANDARDS.md](CODING_STANDARDS.md), [CONTRIBUTING.md](CONTRIBUTING.md), and [RELEASING.md](RELEASING.md).

## License

[MIT](LICENSE).

## Star History

<a href="https://star-history.com/#ifelseboyxx/codex-hud&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date&theme=light" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=ifelseboyxx/codex-hud&type=Date" />
  </picture>
</a>
