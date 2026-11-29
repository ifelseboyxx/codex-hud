# Host Contracts (`codex-cli 0.172+`)

Primary-source contracts verified against local `codex-cli 0.172.0` and upstream `openai/codex` `rust-v0.172.0` / `main` (`0.174.0-alpha.9`).

## 1. Native MCP Statusline Provider (`tui_extensions_statusline`)

- **Gate & Selector**: `[features] tui_extensions_statusline = true` (`/experimental` -> Custom status line) and `[tui] status_line_provider = { server, tool }`.
- **Global Scope Only**: `codex-rs/tui/src/statusline_provider.rs` explicitly rejects project-layer `mcp_servers`, `plugins`, and `marketplaces`.
- **Protocol**: Stdio newline-delimited JSON-RPC 2.0 (`protocolVersion: "2025-06-18"`), implementing `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, and `resources/read`.
- **Tool Advertisement**: Advertise one compact read-only tool (`annotations: { readOnlyHint: true, openWorldHint: false }`) with `_meta["openai/ui"].entrypoints = [{ type: "statusline", resourceUri: "ui://codex-hud/footer" }]`. Because Codex exposes MCP tools to the model, implement `tools/call` cleanly with a concise plain-text summary.
- **Polling & `#62629` Resilience**: Codex polls `resources/read` every `1s` with a `1s` hard timeout (`5s` cold-start `LOOKUP_TIMEOUT`) passing `StatuslineState` in `params._meta["com.openai/codex-statusline-state"]`. Any timeout, JSON-RPC error, or invalid `UiTree` permanently cancels polling until manual `/statusline` reselection. Therefore `resources/read` must return in `<20ms` purely from in-memory `EnrichmentState` and degrade to a minimal valid `UiTree` (or JSON `null`) on unexpected errors, with zero non-JSON-RPC bytes on `stdout`.
- **`UiTree` Wire Format, Caps & Versioning**: Every element follows `ui_tree.rs` / `statusline.d.ts` `#[serde(deny_unknown_fields)]` wire shape — bare string leaves (`string`), `{ type: "text", props?: { color, weight, italic, underline }, children }`, `{ type: "link", props: { href, title? }, children }`, `{ type: "row", props: { gap, background?, wrap? }, children }`, and v2 (`app.cli_version >= 0.174.0`) `{ type: "col", props: { gap }, children }` & `{ type: "badge", props?: { color }, children: [string] }`. Allowed colors are strictly `primary|surface|accent|black|red|green|yellow|blue|magenta|cyan|white|status-*|#RRGGBB` (never `"dim"`; use `"status-metadata"` for muted labels). Decode caps: `<= 64 KiB` JSON, `<= 256` non-null nodes (including string leaves and badge labels), depth `<= 16` (root at `0`), `<= 16 KiB` total UTF-8 leaf text across the whole tree, `link.props.href` strictly `http(s)` `<= 8 KiB` (never emit `file:///` in `UiTree`).
- **Cost & Rate-Limit Semantics**: `account.rate_limits[]` carries `used_percent`, `window_minutes`, and Unix-epoch `resets_at` (`primary_limit` / `secondary_limit`); filter `limit_id === "codex"`. `thread.usage.cost` (`total_cost_usd`, `total_credits`) is displayed only when reported by the host (no local pricing table). `thread.usage.total` is cumulative; single-request `Cache%` and **Cache Anomaly** come exclusively from rollout per-request usage.

## 2. Official Codex Plugin & Marketplace Layout

- **Marketplace**: `.agents/plugins/marketplace.json` referencing `./`.
- **Plugin Manifest**: `.codex-plugin/plugin.json` using strictly `./`-relative paths (`skills`, `mcpServers`, optional `hooks`).
- **Stdio MCP Entry**: `.mcp.json` runs `"command": "node"`, `"args": ["./dist/mcp-statusline.mjs"]`, `"cwd": "."`, with benign allowlisted `env_vars` (`CODEX_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `NO_COLOR`, `COLORTERM`, `TERM`).
- **Immutability**: `plugin_trust.rs` re-hashes the entire plugin directory (`trusted_content_hash`) on every plugin hook execution; never write runtime files inside the plugin root.

## 3. Passive Local Rollouts & Read-Only SQLite

- **Primary Hot Source**: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (`session_meta.timestamp` UTC ISO for exact session start, with local wall-clock `rollout-YYYY-MM-DDTHH-MM-SS-*` filename fallback; `event_msg(token_count)` for `rate_limits.{primary,secondary}.resets_at`, `token_usage_record` for mid-turn context/cache, `response_item` unmatched `call_id` for in-flight tools/MCP, `item_completed` for completed tools/MCP/AgentMessage `content_token_count` decode speed/SubAgentActivity, `task_complete.time_to_first_token_ms` for last-turn TTFT, `compacted` sentinel suppression).
- **Hard-Denied Host Assets**: `auth.json`, `config.toml`, `shell_snapshots/`, `.codex-global-state.json`, `history.jsonl`, `dictation-history/`, `memories/`, `thread_history_*.sqlite`, `logs_*.sqlite`, `app-server-daemon/`, `app-server-control/`, `ipc/`.
- **SQLite Zero-Mutation Contract**: Direct `new DatabaseSync(p, { readOnly: true })` or `?mode=ro` leaves `-shm`/`-wal` files inside **Codex Home** even on cleanly closed WAL DBs; `?immutable=1` drops uncheckpointed `-wal` rows. Optional reads of highest-numbered `state_<N>.sqlite` (`<= 32 MiB`) must run solely through `src/platform/sqlite-readonly.ts` using isolated `0o700` `/tmp` copies (supporting both WAL `-wal`/`-shm` and `migrate-nfs-db` `DELETE`-mode `-journal`).

## 4. Optional Lifecycle Hooks (`~/.codex/hooks.json`)

- **Positional Trust Hash**: Codex keys trust approvals by `[hooks.state."<source_path>:<event>:<group_index>:<handler_index>"]`. `codex-hud wire` must **append** (never prepend) `async: true` hook groups (`SessionStart`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt`, `SessionEnd`), never invoke `--dangerously-bypass-hook-trust`, and exit `0` with empty `stdout` inside `<= 500ms`.
