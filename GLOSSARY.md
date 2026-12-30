# Glossary

## Language

**Codex Home**:
The local OpenAI Codex CLI state root (`CODEX_HOME` or `~/.codex`), strictly read-only on the `codex-hud` hot path.
_Avoid_: Codex dir, host root, user folder

**Hud Home**:
The private `codex-hud` configuration and cache root outside **Codex Home** (XDG on POSIX, AppData on Windows) owning all runtime writes, caches, snapshots, and locks.
_Avoid_: local cache, plugin state

**Statusline Provider**:
The native Codex CLI footer renderer registered through the MCP `tui_extensions_statusline` protocol (`UiTree` over stdio).
_Avoid_: native plugin, TUI widget

**Companion Surface**:
An external terminal view rendering the same **Snapshot ViewModel** outside the Codex TUI (ANSI bar, tmux status bar, split-pane `watch` / CLI popup inspector, or OSC 8 Markdown snapshot).
_Avoid_: fallback UI, sidecar app

**Enrichment State**:
The in-memory session telemetry assembled asynchronously from local read-only rollouts, non-locking Git checks, and optional hook markers so the **Statusline Provider** responds without blocking.
_Avoid_: live cache, sidecar state

**Snapshot ViewModel**:
The single immutable normalized view model consumed by all five parity surfaces.
_Avoid_: display payload, render props

**Activity Snapshot**:
The complete untruncated record of a session's tools, skills, MCP calls, subagents, and telemetry exposed for out-of-band inspection.
_Avoid_: session dump, overflow log, full history

**Agent Progress**:
The live state of coding-agent jobs that the displayed Codex session dispatched through an external tool, read from Agent Progress v1 files and distinct from Codex's own subagents. `codex-hud watch` widens it to every client in the project.
_Avoid_: subagent status, background tasks, job queue

**Quota Window**:
A `5h` (primary) or `7d` (secondary) rate-limit window carrying remaining percentage, window duration, countdown until reset (`3h51m`, `4d7h`), and depletion pace ETA (`~0% 2h12m`) when projected burn exceeds the window budget.
_Avoid_: rate bucket, limit bar

**Context Budget**:
The active effective token ceiling at which Codex CLI triggers automatic context compaction, distinct from the model's nominal maximum window.
_Avoid_: nominal window, max model limit

**Cache Anomaly**:
An unexpected short-interval drop in single-request prompt-cache hit rate between consecutive high-input turns on the same model (excluding cold starts, idle TTL expiry, and context compaction).
_Avoid_: cache miss, TTL expiry, cold start

**Line Module**:
An independently pluggable and reorderable HUD row (`identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents`).
_Avoid_: row widget, footer slot

**Inline Segment**:
An individually toggleable field within a composite HUD row (`model`, `git`, `duration`, `perf`, `badges`, `context`, `quota`, `cost`), grouping identity & performance (`model -> permissions (when non-default) -> dir+git -> duration -> perf -> badges`) above usage (`context -> quota -> cost`).
_Avoid_: chip, pill

**Hook Ownership**:
Exact canonical script-path matching between an unwrapped command in `~/.codex/hooks.json` and a specific `codex-hud` installation, gating whether `unwire` may remove that entry.
_Avoid_: fuzzy hook match
