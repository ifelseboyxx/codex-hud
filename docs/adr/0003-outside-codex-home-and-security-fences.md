# ADR-0003: Store Owned State Outside `Codex Home` and Permanently Fence `config.toml` and `app-server`

- **Status**: Accepted (2026-11-28)

## Context

`~/.codex/` contains Tier-0 credentials (`auth.json`, `shell_snapshots/*.sh`), `0600` host config with MCP secrets (`config.toml`, strictly validated by `--strict-config` and growing up to 1.5 MB with `[projects]` tables), and `0700` authenticated control sockets (`app-server-daemon`, `app-server-control`, `ipc.sock`). Furthermore, opening a WAL SQLite DB directly inside `~/.codex/` with `node:sqlite` `{ readOnly: true }` creates leftover `-shm`/`-wal` sidecars.

## Decision

1. Place all `codex-hud` configuration, caches, snapshots, and locks outside **Codex Home**, inside private `0o700`/`0o600` **Hud Home** directories.
2. Permanently forbid reading or writing `config.toml`, connecting to `app-server`/`ipc` sockets, importing any network module, or referencing credential files/env vars via static AST fences (`AST-01..04`).
3. Delegate MCP registration to Codex's own `codex plugin` / `codex mcp add` commands and restrict optional host edits solely to append-only `~/.codex/hooks.json` inside one AST-fenced writer (`src/cli/installer/hooks-config.ts`).

## Consequences

- Eliminates credential exposure, TOML corruption, `--strict-config` failures, and `app-server` privilege escalation by construction.
- Intentionally omits mid-turn streaming TTFT, pre-call MCP server connection status, and passive turn-0 default model display until a turn starts or native MCP mode is active.
