# Host Contracts (`codex-cli 0.172+`)

Primary-source contracts verified against local `codex-cli 0.172.0` and upstream `openai/codex` `rust-v0.172.0` / `main` (`0.174.0-alpha.9`).

## 1. Native MCP Statusline Provider (`tui_extensions_statusline`)

- **Gate & Selector**: `[features] tui_extensions_statusline = true` (`/experimental` -> Custom status line) and `[tui] status_line_provider = { server, tool }`.
- **Global Scope Only**: `codex-rs/tui/src/statusline_provider.rs` explicitly rejects project-layer `mcp_servers`, `plugins`, and `marketplaces`.
- **Protocol**: Stdio newline-delimited JSON-RPC 2.0 (`protocolVersion: "2025-06-18"`), implementing `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, and `resources/read`.
- **Tool Advertisement**: Advertise one compact read-only tool (`annotations: { readOnlyHint: true, openWorldHint: false }`) with `_meta["openai/ui"].entrypoints = [{ type: "statusline", resourceUri: "ui://codex-hud/footer" }]`. Because Codex exposes MCP tools to the model, implement `tools/call` cleanly with a concise plain-text summary.
- **Polling & `#62629` Resilience**: Codex polls `resources/read` every `1s` with a `1s` hard timeout (`5s` cold-start `LOOKUP_TIMEOUT`) passing `StatuslineState` in `params._meta["com.openai/codex-statusline-state"]`. Any timeout, JSON-RPC error, or invalid `UiTree` permanently cancels polling until manual `/statusline` reselection. Therefore `resources/read` must return in `<20ms` purely from in-memory `EnrichmentState` and degrade to a minimal valid `UiTree` (or JSON `null`) on unexpected errors, with zero non-JSON-RPC bytes on `stdout`.
- **`UiTree` Wire Format, Caps & Versioning**: Every element follows `ui_tree.rs` / `statusline.d.ts` `#[serde(deny_unknown_fields)]` wire shape — bare string leaves (`string`), `{ type: "text", props?: { color, weight, italic, underline }, children }`, `{ type: "link", props: { href, title? }, children }`, `{ type: "row", props: { gap, background?, wrap? }, children }`, and v2 (`app.cli_version >= 0.174.0`) `{ type: "col", props: { gap }, children }` & `{ type: "badge", props?: { color }, children: [string] }`. Allowed colors are strictly `primary|surface|accent|black|red|green|yellow|blue|magenta|cyan|white|status-*|#RRGGBB` (never `"dim"`; use `"status-metadata"` for muted labels). Decode caps: `<= 64 KiB` JSON, `<= 256` non-null nodes (including string leaves and badge labels), depth `<= 16` (root at `0`), `<= 16 KiB` total UTF-8 leaf text across the whole tree, `link.props.href` strictly `http(s)` `<= 8 KiB` (never emit `file:///` in `UiTree`). **Multi-row & inline whitespace contract (`ui_tree/render/{prepare,text}.rs`, `bottom_pane/chat_composer/composer_layout.rs`)**: `row` prepares every child in an isolated `InlineText` stream that strips leading and trailing ASCII spaces/tabs; compound styled **Inline Segment** nodes and activity items must nest styled `text`/string children inside one `text` node so inter-span spaces stay inside a single `InlineText` stream. On baseline v1 (`0.171–0.173`, without `col`), `sanitize_leaf` and `InlineText::push_leaf` preserve `\n` into separate `PreparedText.lines`, so a root `text` container with pure nested `text`/string children and `\n` breaks renders true semantic multi-line rows without nesting `row`. Codex `FooterLayout::cap` bounds the status surface to at most `4` rows (`clamp((workspace_height + 2) / 4, 2, 4)`), so live `UiTree` output caps itself to `<= 4` rows and locks multi-row v2 `col` child rows to `wrap: "nowrap"` so narrow terminals right-ellipsize individual lines instead of pushing row 4 off the footer budget.
- **Cost, Permissions & Rate-Limit Semantics**: `account.rate_limits[]` carries `used_percent`, `window_minutes`, and Unix-epoch `resets_at` (`primary_limit` / `secondary_limit`); filter `limit_id === "codex"`. `thread.usage.cost` (`total_cost_usd`, `total_credits`) is displayed only when reported by the host (no local pricing table). `thread.usage.total` is cumulative; single-request `Cache%` and **Cache Anomaly** come exclusively from rollout per-request usage. `thread.approval` (`{ policy: "untrusted"|"on-request"|"granular"|"never", reviewer }`) and `thread.permissions` (`{ display_name, type: "disabled"|"managed"|"external", file_system?, network? }`) report live permissions from startup (`codex --yolo` emits `policy: "never"` + `type: "disabled"`).

## 2. Official Codex Plugin & Marketplace Layout

- **Marketplace**: `.agents/plugins/marketplace.json` referencing `./`.
- **Plugin Manifest**: `.codex-plugin/plugin.json` using strictly `./`-relative paths (`skills`, `mcpServers`, optional `hooks`).
- **Stdio MCP Entry**: `.mcp.json` runs `"command": "node"`, `"args": ["./dist/mcp-statusline.mjs"]`, `"cwd": "."`, with benign allowlisted `env_vars` (`CODEX_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_STATE_HOME`, `AGENT_PROGRESS_DIR`, `NO_COLOR`, `COLORTERM`, `TERM`).
- **Immutability**: `plugin_trust.rs` re-hashes the entire plugin directory (`trusted_content_hash`) on every plugin hook execution; never write runtime files inside the plugin root.

## 3. Passive Local Rollouts & Read-Only SQLite

- **Primary Hot Source**: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (`session_meta.timestamp` UTC ISO for exact session start, with local wall-clock `rollout-YYYY-MM-DDTHH-MM-SS-*` filename fallback; `turn_context` / `thread_settings_applied` for `approval_policy` and `sandbox_policy`, supplemented before turn 1 by read-only SQLite `threads.{approval_mode,sandbox_policy}`; `event_msg(token_count)` for `rate_limits.{primary,secondary}.resets_at`, `token_usage_record` for mid-turn context/cache, `response_item` unmatched `call_id` for in-flight tools/MCP, `item_completed` for completed tools/MCP/AgentMessage `content_token_count` decode speed/SubAgentActivity, `task_complete.time_to_first_token_ms` for last-turn TTFT, `compacted` sentinel suppression).
- **Hard-Denied Host Assets**: `auth.json`, `config.toml`, `shell_snapshots/`, `.codex-global-state.json`, `history.jsonl`, `dictation-history/`, `memories/`, `thread_history_*.sqlite`, `logs_*.sqlite`, `app-server-daemon/`, `app-server-control/`, `ipc/`.
- **SQLite Zero-Mutation Contract**: Direct `new DatabaseSync(p, { readOnly: true })` or `?mode=ro` leaves `-shm`/`-wal` files inside **Codex Home** even on cleanly closed WAL DBs; `?immutable=1` drops uncheckpointed `-wal` rows. Optional reads of highest-numbered `state_<N>.sqlite` (`<= 32 MiB`) must run solely through `src/platform/sqlite-readonly.ts` using isolated `0o700` `/tmp` copies (supporting both WAL `-wal`/`-shm` and `migrate-nfs-db` `DELETE`-mode `-journal`).

## 4. Optional Lifecycle Hooks (`~/.codex/hooks.json`)

- **Positional Trust Hash**: Codex keys trust approvals by `[hooks.state."<source_path>:<event>:<group_index>:<handler_index>"]`. `codex-hud wire` must **append** (never prepend) `async: true` hook groups (`SessionStart`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`, `SessionEnd`), never invoke `--dangerously-bypass-hook-trust`, and exit `0` with empty `stdout` inside `<= 500ms`.

## 5. Agent Progress v1 (dispatched agent jobs)

A file contract between any tool that dispatches coding agents (the writer) and any status display (the reader). Neither side depends on the other. `codex-hud` is a reader: `src/collectors/agent-progress.ts` never writes to or deletes from the directory.

- **Location**: `$AGENT_PROGRESS_DIR`, else `${XDG_STATE_HOME:-~/.local/state}/agent-progress/` (`0o700`). The writer creates one `<unix-ms>-<pid>.json` (`0o600`) per dispatch, replaces it atomically, and removes files older than a day on its next dispatch.
- **Shape**: timestamps are Unix seconds with fractions; `cwd` is the directory the dispatch ran in; `caller` is the dispatching CLI (`claude`, `codex`, `agy`, ...), or an empty string. The optional `session_id` is that CLI's session (`CODEX_THREAD_ID` for Codex), or an empty string.

  ```json
  {
    "version": 1, "source": "example-runner", "pid": 4242, "caller": "codex",
    "session_id": "01a2c62a-4d6c-7470-a827-f7cd27ed97ee", "cwd": "/abs/project",
    "started_at": 1798603615.8, "closed_at": null,
    "jobs": [{
      "id": "intro", "agent": "agy", "name": "Gemini", "title": "Rewrite intro", "state": "running",
      "started_at": 1798603615.8, "last_at": 1798603640.1, "ended_at": null,
      "action": { "kind": "run", "target": "pnpm test" }, "steps": 17, "reason": ""
    }]
  }
  ```

- **States**: `queued`, `running`, and the finished states `success`, `failed`, `timeout`, `timeout_partial`, `cancelled`, which always carry `ended_at`. `action` is `null` or `{ kind, target }` with `kind` one of `read`, `search`, `edit`, `run`, `tool`, `think`, `reply` and a `target` that may be empty. The writer redacts and shortens `target` and `reason`.
- **Project filter**: show a run only when its `cwd` equals, contains, or is inside the session directory (compared after resolving symlinks).
- **Session filter**: hide a run whose `caller` is another CLI, or whose `session_id` is neither the displayed thread nor one of its subagents. A run that leaves either one empty is not hidden by it.
  - `session_id` is compared only when the thread is certain: named by the host, `--thread` or `CODEX_HUD_THREAD_ID`, or matched by tmux pane. A session guessed from the directory hides no Codex run. Neither does a thread prefix that fits several sessions, nor a session with `32` or more recorded subagents, because later ones are not recorded.
  - `codex-hud watch` applies no session filter. It lists the runs of every client in the project and ends each row with `from <client>`.
- **Silence**: a running job is quiet at `90s` since `last_at` and shows `no activity` at `300s`. Both are hints and never imply failure.
- **Lifetime**: finished results stay for `30s` after `closed_at`. When `closed_at` is `null` and `pid` is gone, unfinished jobs read `interrupted`, and the run disappears `10min` after its latest `last_at`.
- **Untrusted input**: strip control characters and escape sequences and truncate by width. Skip a file silently when its `version` is unknown or any field is missing, mistyped, or out of range. Ignore unknown fields: new fields keep `version`, and only a changed meaning raises it.
- **Read bounds**: each background refresh reads the `256` newest dispatches of any project, `<= 128 KiB` each, regular files only, refusing a symlinked file or progress directory. `resources/read` only recomputes elapsed time and silence from memory.
- **Rows**: the `UiTree` and ANSI bar show at most `3` job rows under every preset, and the ANSI bar adds a `… +N more` row. The inspector overview scrolls and lists every job. `bar --single-line` puts all jobs on its row, in at most half of it when any configured line has content. The `UiTree` keeps identity and usage, replaces the activity rows, and stays within `3` rows, because `codex-cli 0.180` draws only `3` provider rows at any terminal height and drops the rest silently. Jobs that do not fit one per row share a single row with each job's name, time, and status (with the failure reason when it fits), ending in `+N more` when needed. The tmux bar, Markdown snapshot, and `tools/call` summary omit jobs.
