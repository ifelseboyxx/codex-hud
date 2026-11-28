# Architecture Overview

This document defines the runtime entrypoints, directory-driven layer matrix, state ownership seams, and machine-enforced architecture gates of `codex-hud`.

## Runtime Entrypoints

`codex-hud` compiles via Vite 8 / Rolldown into four standalone, unhashed artifacts in `dist/` (never tracked on `main` per [ADR-0001](adr/0001-keep-dist-off-main-use-plugin-dist.md); shipped in npm tarballs and the CI-managed `plugin-dist` release branch):

| Entrypoint | Bundle | Role |
| :--- | :--- | :--- |
| `src/mcp-entry.ts` | `dist/mcp-statusline.mjs` | Ultra-fast-boot (`<200ms`) stdio MCP **Statusline Provider** (`codex-hud-mcp`) returning `<20ms` in-memory `UiTree` frames to Codex CLI `>= 0.171.0`. |
| `src/cli-entry.ts` | `dist/cli.mjs` | Thin command-registry dispatcher (`codex-hud`) for `watch`, `bar`, `tmux`, `snapshot`/`-p`, `preview`, `configure`, `setup`, `wire`/`unwire`, `hook-ingest`, `doctor`, `clean`, and `mcp-statusline`. |
| `src/index.ts` | `dist/index.mjs` + `dist/index.d.mts` | Public TypeScript SDK surface verified under `isolatedDeclarations` and strict `NodeNext` compilation. |

## Directory-Driven Layer Matrix

Layer membership is derived exclusively from directory prefixes with zero hardcoded filename allowlists, verified by `scripts/validate-architecture.ts` (Tarjan SCC zero cycles + transitive purity):

| Layer | Directory / Files | Allowed Dependencies | Purity & Security Invariants |
| :--- | :--- | :--- | :--- |
| **Layer 0 (`domain`)** | `src/domain/**` | `domain` | 100% pure; zero `node:fs`/`child_process`/`sqlite`/`os`; zero `process.*`, `Date.now()`, or zero-arg `new Date()`. |
| **Layer 1 (`platform`)** | `src/platform/**` | `domain`, `platform` | Effectful OS/FS/Lock/SQLite deep modules receiving explicit `RuntimeContext`; `sqlite-readonly.ts` is the sole `node:sqlite` gateway (`AST-04`). |
| **Layer 2 (`collectors`)** | `src/collectors/**` | `domain`, `platform`, `collectors` | Strictly read-only on **Codex Home**; raw `node:fs` writes forbidden (`AST-03`); all cache writes route through Hud-Home-scoped `platform/atomic-fs.ts`. |
| **Layer 3 (`render`)** | `src/render/**` | `domain`, `render` | 100% transitively pure across all Line Modules, 5 parity surfaces (`mcp-uitree`, `ansi-bar`, `tmux-bar`, `inspector`, `markdown`), and `configure-tui`. |
| **Layer 4A (`mcp`)** | `src/mcp/**` | `domain`, `platform`, `collectors`, `render`, `mcp` | Zero-dependency stdio JSON-RPC 2.0 server and background async enrichment; zero edges with `src/cli/`. |
| **Layer 4B (`cli`)** | `src/cli/**` | `domain`, `platform`, `collectors`, `render`, `cli` | Thin CLI subcommands, alt-screen TTY runner, and AST-enforced single `hooks.json` writer (`src/cli/installer/hooks-config.ts`). |
| **Layer 5 (`entrypoints`)** | `src/mcp-entry.ts`, `src/cli-entry.ts`, `src/index.ts` | All layers below | Thin composition roots wiring concrete `RuntimeContext` and adapters. |

## Single ViewModel & State Ownership

- **Single Source of Truth**: `src/domain/schema.ts` owns all Line Module IDs (including `requiredCollectors`), Inline Segments, Presets, and Config field metadata.
- **Canonical Pipeline**: Both **Statusline Provider** and **Companion Surface** modes project into one `SessionState` -> `buildSnapshotViewModel` -> 5 parity renderers.
- **Outside-Codex-Home Storage**: All owned configuration, caches, hook markers, locks, and `0o600` OSC 8 Markdown snapshots live inside **Hud Home** (`$XDG_CONFIG_HOME/codex-hud` and `$XDG_CACHE_HOME/codex-hud` on POSIX; `%APPDATA%`/`%LOCALAPPDATA%` on Windows), keeping the **Codex Home** hot path strictly zero-write.
