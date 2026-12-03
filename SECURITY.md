# Security Policy

`codex-hud` is built around four non-negotiable security red lines enforced both at runtime and statically in `pnpm verify`.

## Security Guarantees

1. **Zero Credential Contact & Zero Network**:
   - `src/` is statically fenced (`AST-01`, `AST-02`) against importing any network module (`node:http`, `node:http2`, `node:https`, `node:net`, `node:tls`, `node:dgram`, `node:dns`, `undici`), calling `fetch` or `WebSocket`, spawning OS keychain binaries (`security`, `secret-tool`, `cmdkey`), or referencing `auth.json`, `config.toml`, `shell_snapshots`, `.codex-global-state.json`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `app-server-daemon`, `app-server-control`, `ipc.sock`, `thread_history_*`, or `logs_*`.
   - Runtime `dependencies` and `optionalDependencies` are strictly empty (`PKG-01`).
   - Git working-tree comparisons run with a private Git directory and allowlisted settings. The source repository is queried for branch metadata against an empty worktree.
2. **Strictly Read-Only `Codex Home` Hot Path**:
   - All owned config, caches, hook markers, locks, and OSC 8 Markdown snapshots live outside `~/.codex/` inside private **Hud Home** (`0o700` directories / `0o600` files).
   - Optional reads of `state_<N>.sqlite` (`<= 32 MiB`) run solely through `src/platform/sqlite-readonly.ts` (`AST-04`) using isolated `0o700` temporary copies for active WAL or DELETE `-journal` sidecars so `~/.codex/` never receives `-shm`/`-wal` side effects.
3. **Explicit, Append-Only, Rollback-Safe Host Wiring**:
   - `codex-hud` never edits `~/.codex/config.toml` directly; MCP registration uses official `codex plugin` or `codex mcp add`.
   - Optional `~/.codex/hooks.json` edits occur exclusively via `codex-hud wire` / `unwire` inside one AST-fenced writer (`src/cli/installer/hooks-config.ts`, `AST-03`), strictly appending `async: true` hook groups to preserve existing Codex positional trust hashes, verifying canonical script ownership before removal, and never invoking `--dangerously-bypass-hook-trust`.
4. **Terminal, Multiplexer, and Privacy Hardening**:
   - All untrusted external text is stripped of 7/8-bit ANSI/OSC/DCS/SOS/PM/APC escapes, C0/C1 controls, and bidi/zero-width spoofing code points (`src/domain/text.ts`).
   - `tmux` output escapes `# -> ##` to block `#(shell-cmd)` and format injection.
   - Streaming rollout and hook-ingest parsers project strictly allowlisted scalar counters and identifiers, discarding raw user prompts, `tool_input`, `tool_response`, file diffs, and assistant message text before caching or rendering.

## Reporting a Vulnerability

Please open a private GitHub Security Advisory on `ifelseboyxx/codex-hud` (or contact the maintainer privately) with:
- Affected version and OS / Node.js / `codex-cli` versions.
- Minimal reproduction steps or fixture payload.
- Impact assessment against the four security boundaries above.

Do not include personal credentials, `auth.json`, `config.toml`, or private session transcripts in issue reports.
