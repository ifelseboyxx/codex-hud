# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.2.0] - 2026-11-29

### Added

- **Local Quota Reset Times**: Added DST-safe local reset timestamps formatted from `resets_at` across all 5 rendering surfaces (`(resets HH:MM)` on the same local day, `(resets MM-DD HH:MM)` on another day, or `(reset)` when expired), powered by pure `utcOffsetMinutes` timezone offset injection via `RuntimeContext` and `SnapshotViewModelOptions`.
- **Invoked Activity Visibility & Tool Frequencies**: Added `ActivitySummary.mcpsInvoked` (symmetric `mcps:invoked/mounted` alongside `skills:invoked/loaded`) and `AggregatedActivity.toolFrequencies` (per-tool call frequency sorted by running status then call count). Native MCP statusline (`S1` v1/v2) and `compact` ANSI views now inline invoked tool frequencies, invoked skills, and invoked MCP servers with call counts (up to a 12-item safety cap, omitting idle loaded/mounted entries), and `codex_hud_statusline` `tools/call` returns a bounded multi-line plain-text summary without horizontal column clipping.

### Changed

- **Codex CLI Native Segment Alignment**: Reordered inline segments and all 5 parity surfaces (`mcp-uitree`, `ansi-bar`, `tmux-bar`, `inspector`, `markdown`) to match the canonical Codex CLI `StatusLineItem` order (`model -> git -> context -> 5h -> 7d -> cost`), placing `codex-hud` enhanced telemetry (`perf`, `badges`) and `activity` cleanly afterward without interrupting the native backbone. Multi-line ANSI and v2 MCP `UiTree` views wrap enhanced telemetry onto a dedicated balanced row when needed to prevent truncation on 112-120 column terminals.

### Removed

- **Quota Countdown & Pace Forecast Clutter**: Removed relative quota countdowns (`1h45m`, `3d20h`) and quota pace forecasts (`~41%`, `~0% 3h9m`) from all surfaces, along with `QuotaPaceForecast`, `QuotaPaceStatus`, `ResolvedQuotaWindow.remainingSeconds`, and `formatCountdownSeconds` from the pre-1.0 domain API.

## [v0.1.1] - 2026-11-28

### Fixed

- **Native MCP `UiTree` Wire Protocol (`Status line failed · /statusline`)**: Aligned `src/render/surfaces/mcp-uitree.ts` and `src/render/surfaces/mcp-uitree-caps.ts` with Codex CLI `0.172+` `ui_tree.rs` / `statusline.d.ts` `#[serde(deny_unknown_fields)]` schema (`props` + `children` with bare string leaves, valid `status-metadata` color replacing invalid `"dim"`, v2 `col.props.gap` & `badge.props.color` / `children: [string]`, bare string fallback, and exact Codex decode cap accounting across node count, depth `<= 16` from root `0`, cumulative `<= 16 KiB` leaf text, and `http(s)` link sanitization).
- **MCP `StatuslineState` Object Fields & Default Service Tier**: Fixed `src/mcp/state-codec.ts` to decode object-shaped `thread.approval.policy` and `thread.permissions.display_name` with boundary sanitization, and updated `src/domain/view-model.ts` to suppress default `service_tier: "normal"` while normalizing `"fast"` to `Fast`.
- **Read-Only SQLite `threads` Discovery (`codex-cli 0.172.0`)**: Updated `src/collectors/session-resolver.ts` to query `COALESCE(recency_at, updated_at)` with epoch-second normalization, exclude archived rows via `archived_at IS NULL`, and filter subagents (`source`, `thread_source`, `agent_path`, `attached_thread_parent_id`) in SQL before `LIMIT 40`.
- **ANSI `mcps` Line Mounted Symbol**: Changed mounted MCP server prefix in `src/render/lines/mcps.ts` from `·` to `○` so it no longer collides with the ` · ` item separator.
- **Contract Tests & Docs**: Added strict `serde(deny_unknown_fields)` `UiTree` wire validator (`tests/lib/codex-uitree-validator.ts`, `tests/mcp-uitree-contract.test.ts`), unit tests for `state-codec` and SQLite `session-resolver`, refreshed `assets/preview.svg`, and updated `docs/host-contracts.md` and `RELEASING.md`.

## [v0.1.0] - 2026-11-28

### Highlights

- Initial public release of `codex-hud`: a zero-credential, zero-network, zero-runtime-dependency live terminal HUD and native MCP **Statusline Provider** for OpenAI Codex CLI (`codex-cli >= 0.171.0`).
- Ships one canonical `SnapshotViewModel` driving 5 numerically aligned parity surfaces: Native MCP `UiTree` (`S1`), External ANSI Bar (`S2`), tmux Status Bar (`S3`), Watch / Popup Inspector (`S4`), and `0o600` OSC 8 Markdown Snapshot (`S5`).
- Enforces 14 machine-verified architecture, purity, and security guardrails under `pnpm verify` with zero warnings.

### Added

- **Domain & Platform Foundation (Wave 1)**:
  - Single-source-of-truth schema (`src/domain/schema.ts`), schema-driven config parser and narrow-width normalizer (`src/domain/config.ts`), quota window and pace forecaster (`src/domain/quota.ts`), context compaction sentinel suppression and single-request cache-anomaly detection (`src/domain/telemetry.ts`), and unified `buildSnapshotViewModel` (`src/domain/view-model.ts`).
  - Hardened filesystem and process boundaries (`src/platform/`): symlink-refusing `lstat` + `O_NOFOLLOW | O_NONBLOCK` readers, Hud Home `0o700`/`0o600` atomic cache writers asserting zero writes inside `Codex Home`, lexicographically ordered `dev/ino` stale-reclaim file locks, reverse-order byte-exact file transactions, and the sole `node:sqlite` gateway supporting WAL and `DELETE` `-journal` modes with zero host-directory mutation.
- **Read-Only Collectors & Pure Renderers (Wave 2)**:
  - Incremental prefix-hashed streaming rollout parser (`src/collectors/rollout/`) with strict field allowlist projection, non-locking isolated-env Git collector (`src/collectors/git.ts`), private `0o600` hook-state store (`src/collectors/hook-state.ts`), lenient/strict config store (`src/collectors/config-store.ts`), and 3-tier session correlation (`src/collectors/session-resolver.ts`).
  - Seven pure Line Modules (`identity`, `usage`, `activity`, `tools`, `skills`, `mcps`, `agents`), 5 parity surfaces (`mcp-uitree` with `>=0.174.0` v2 gating and hard decode caps, `ansi-bar`, `tmux-bar` with `# -> ##` escaping, `inspector`, `markdown` with wall-clock-free `contentDigest`), and pure two-level `configure-tui`.
- **Native MCP Statusline Server & CLI (Wave 3)**:
  - Zero-dependency 7-method stdio JSON-RPC 2.0 server (`codex-hud-mcp` / `codex-hud mcp-statusline`) with `<200ms` cold boot, `<20ms` non-blocking in-memory `resources/read`, and `#62629`-safe fallback degradation.
  - Complete CLI command suite: `watch`, `bar`, `tmux`, `snapshot` / `-p`, `preview`, `configure`, `setup`, `wire` / `unwire`, `hook-ingest`, `doctor`, and `clean`.
- **Packaging, Documentation & Release Automation (Wave 4)**:
  - Bilingual documentation (`README.md`, `README.zh-CN.md`), deterministic SVG preview generator (`scripts/render-preview-svg.mts`), `SECURITY.md`, `CONTRIBUTING.md`, `RELEASING.md`, release verification/staging CLI (`scripts/release.mts`), and SHA-pinned GitHub Actions CI + `plugin-dist` release automation (`.github/workflows/{ci,release}.yml`).
