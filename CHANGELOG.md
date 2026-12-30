# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [v0.9.1] - 2026-12-30

### Fixed

- **agent progress**: show only the jobs that the displayed Codex session or its subagents dispatched. Jobs started by another client, such as Claude Code, or by another Codex window in the same project no longer appear. Jobs that do not name their client or session are still shown, and so is every Codex job when `codex-hud bar` can only guess the session.
- **watch**: list the jobs of every client in the project and name the client that started each one.

## [v0.9.0] - 2026-12-30

### Added

- **agent progress**: show up to three live rows for coding agents that another tool dispatched for the same project, with elapsed time, current action, steps, and how long each has been silent. The rows read Agent Progress v1 files (`docs/host-contracts.md` §5), appear in the native footer, `codex-hud bar`, and `codex-hud watch` under every preset, and need no configuration. In the native footer they replace the activity rows while a job is shown, and several jobs share one row. Output is unchanged when there is nothing to show.
- **mcp**: forward `XDG_STATE_HOME` and `AGENT_PROGRESS_DIR` to the plugin's MCP server.

### Changed

- **docs**: render the README preview from the native Codex footer with sample agent jobs.

## [v0.8.5] - 2026-12-20

### Fixed

- **session resolver**: use rollout start timestamps to break equal filesystem `mtime` ties, keeping fallback session selection deterministic across filesystems with coarse timestamp resolution.

## [v0.8.4] - 2026-12-20

### Fixed

- **test**: use Node's specific `--disable-warning=ExperimentalWarning` flag for the supported `node:sqlite` runtime warning so other diagnostics remain visible in CI.
- **verify**: ignore temporary `.codex-hud-staging-*` build directories during formatting checks so parallel build and verification steps do not race on generated bundles.

## [v0.8.3] - 2026-12-20

### Fixed

- **test**: suppress Node's expected `ExperimentalWarning` for `node:sqlite` on supported Node 24 runtimes so the zero-warning verification suite can pass without hiding other diagnostics.

## [v0.8.2] - 2026-12-20

### Fixed

- **platform**: canonicalize non-symlink path aliases with the native `realpath` implementation so Git and HUD path checks stay aligned on Windows.

### Security

- **security**: validate canonical roots, parent containment, and file identity while resolving safe paths through non-symlink aliases.

## [v0.8.1] - 2026-12-10

### Changed

- **git**: honor host global/system gitconfig, `[includeIf]`, `~user/`/`%(prefix)/` `core.excludesFile`, and XDG ignore files by replaying only allowlisted settings and validated ignore copies into the private Git comparison directory (restoring strict global/system config isolation at comparison time).

### Security

- **git**: add budgeted pre-flight validation of repo-local and host Git config `[include]`/`[includeIf]`/`core.worktree` chains with a Git-syntax lexer, hop-by-hop symlink traversal (`readlinkSync`), open-path relative include resolution, deterministic executable and `GIT_CONFIG_SYSTEM`/`GIT_CONFIG_NOSYSTEM` binding, `-c safe.bareRepository=explicit`, fd-bound `.git`/`commondir` pointer reads, and post-probe identity verification.
- **git**: enforce unified Codex Home, regular-file, leaf/direct-parent symlink refusal (plus full ancestor symlink refusal inside repository roots), and `256 KiB` size bounds across `.git/info/exclude` and all `core.excludesFile`/XDG ignore sources; key the in-memory Git cache by platform-aware config and source environment variables.

## [v0.8.0] - 2026-12-03

### Changed

- **Unified Two-Domain Git Display across All 5 Surfaces (`S1`-`S5`)**: Replaced legacy symbol stacks (`+!?$`) with a clear two-domain layout (`git:(branch =N ↑A↓B) Nf +X -Y`) showing conflict counts (`=N` when present) and upstream sync inside parentheses and deduplicated changed file count (`Nf`) plus line counts (`+X -Y`) outside; narrow layouts degrade cleanly to `git:(branch =N) Nf`.
- **Bounded Untracked Text Line Counting**: Added deduplicated `changedFiles` tracking and `--untracked-files=all` support in `src/collectors/git.ts` and `src/collectors/git-untracked.ts`, including non-binary untracked text file lines in `+N` under strict file-count, byte-size, symlink, and fail-closed repo-root containment bounds.

### Fixed

- **Clean MCP Stdio Shutdown & Async `EPIPE` Hardening**: Fixed `src/mcp/stdio-rpc.ts`, `src/mcp/statusline-server.ts`, `src/mcp-entry.ts`, and `src/cli-entry.ts` (`mcp-statusline`) so `SIGINT`/`SIGTERM` cleanly pause/unref `stdin`, cancel in-flight async Git enrichment via `AbortSignal` (cleaning up temporary Git isolation dirs), exit cleanly even under backpressured `stdout`, absorb async and same-tick `stdout` `EPIPE` errors without uncaught exceptions, and resolve `closed` immediately on pre-ended `stdin`.

## [v0.7.0] - 2026-12-03

### Added

- Show Git line additions and deletions beside the branch on all five HUD surfaces when space permits. Counts include staged and unstaged changes to tracked text.

### Security

- Isolate working-tree Git status and diff from repository command configuration. Git compares tracked files without running configured clean or process filters.

## [v0.6.0] - 2026-12-02

### Added

- **Front-Loaded Non-Default Permissions Indicator across All 5 Surfaces (`S1`-`S5`) & CLI `--json`**: Added `src/domain/permissions.ts` (`normalizeApprovalPolicy`, `normalizeSandboxPolicy`, `resolvePermissionsInfo`, `mergePolicyPair`) and `SnapshotViewModel.permissions` to surface non-default Codex execution modes right after the Model capsule without adding extra footer rows (`⏵⏵ YOLO` in bold red / v2 `danger` badge, `⏵ Full Access` and `⏵ Auto-approve` in bold yellow / v2 `warning` badge, and `Read Only` in muted gray / v2 `info` badge), staying silent in default safe mode (`on-request` + `workspace-write`) and respecting the `badges` segment and `zen` / `supplement` presets. Also exposed `permissions` in `codex-hud bar --json` / `tmux --json` and added `HudSeverity` as the shared domain severity type (`src/domain/schema.ts`).
- **Live MCP, Rollout & Read-Only SQLite Policy Parity**: Decoded `thread.approval` and `thread.permissions` in MCP `StatuslineState` (accepting policy-only cold-start frames), `turn_context` and `thread_settings_applied` (including `{ granular }` approval maps and `{ type: "disabled" | "managed" | "read-only" }` sandboxes) in rollout parsing with `ROLLOUT_PARSER_REV` bumped to `3`, and `threads.{approval_mode,sandbox_policy}` in read-only SQLite discovery prior to turn 1.

### Security

- **Hardened Sandbox Normalization & Atomic Policy-Pair Merging**: Sanitized untrusted `display_name` values before unrestricted-label checks and guarded non-unrestricted `managed`, `external`, and explicit-type sandbox profiles against escape/control/bidi/newline-obfuscated `Full Access` spoofing. Unified atomic policy-pair fallback (`mergePolicyPair`) across both MCP enrichment (`src/mcp/enriched-adapter.ts`) and passive rollout/SQLite collection (`src/collectors/host-adapter.ts`) so partial live or tail-cut policies never splice with stale `danger-full-access` into a false `YOLO`, and collapsed empty post-sanitization policy labels to `null` in `buildSnapshotViewModel`.

## [v0.5.1] - 2026-12-02

### Fixed

- **Stable Cold-Start Context Bar across All 5 Surfaces (`S1`-`S5`)**: Kept the 10-cell `Context` bar rendered before first-turn token usage arrives (`Context ░░░░░░░░░░ 0%`, `Context ░░░░░░░░░░ 0% (0/512k)` when only the effective window is known, and `Context ░░░░░░░░░░ -- (172k)` when positive tokens lack a window) so row 2 never jumps on cold start in native MCP `UiTree` (v1 & v2), ANSI bar (including narrow mode), tmux bar, Watch/Popup inspector, or Markdown snapshots, while still hiding `Context` on presets that disable the segment (such as `supplement`).
- **Unified Progress-Bar Math & Zero-Usage Styling Parity**: Extracted `computeProgressBarCells` (`ProgressBarCells` with prebuilt `filledText`/`emptyText`) in `src/render/ansi.ts` and `describeContextDisplay` (`hasProgress`) in `src/render/lines/usage.ts` as the single source of truth across all 5 surfaces, ensuring explicit `usedTokens: 0` matches `usedTokens: null` muted styling and eliminating redundant empty-bar ANSI color escapes.

## [v0.5.0] - 2026-12-02

### Changed

- **Compact 2-3 Row Default Statusline (`Skills │ MCPs │ Agents`)**: Removed built-in tool call noise (`exec`, `web.search`, `ImageView`, `apply_patch`) from the default `activity` summary row and merged active skills, mounted/active external MCP servers, and subagents onto row 3 (`running+failed -> running -> failed -> Skills -> MCPs -> Agents`), preventing Codex CLI's 3-row footer cap from truncating Skills/MCPs on standard terminals. Built-in tool frequencies remain accessible in companion `tools`, the `agents` preset, `watch`, `-p`, and Markdown snapshots.
- **Mounted External MCP Visibility & Built-In Filtering**: Surfaced mounted external MCP servers on row 3 as soon as they connect in `world_state.tools` (switching live to `◐` when running and `✗` / `!N` when failing), while filtering Codex's five built-in pseudo-MCP namespaces (`codex_apps`, `codex_tui`, `codex_hud`/`codex-hud`, `node_repl`, `cua_repl`) uniformly across all 5 surfaces.
- **Native Independent `mcps` Line & Shared Tool Badges**: Aligned `buildDetailLineChildren('mcps')` with ANSI (`○` for mounted servers and `(!N)` failure counts), removed dead `ActivitySummaryCategory` fields, and extracted shared `formatToolFrequencyLabels` across `mcp-uitree-activity` and `tmux-bar`.

### Fixed

- **Implicit & Injected Skill Detection (`rtk read`, Shell Reads, Forked Threads)**: Extracted a single-pass quote-aware shell read parser (`src/collectors/rollout/skills.ts`) capturing `SKILL.md` loads from `rtk read`, `cat`, `head`, `tail`, `sed`, `nl`, `bat`, `less`, `more`, `awk`, `$HOME` prefixes, and multi-file compound commands while rejecting non-completed (`failed`, `declined`, `canceled`, missing status, non-zero exit), search, wildcard, output-redirect, `||` fallback, and `sed`/`awk` script-expression false positives. Added strict `<skill><name>...<path>.../SKILL.md</path>...</skill>` fallback for forked/subagent rollouts with bidirectional cross-source deduplication and same-turn follow-up read suppression.
- **Rollout Dictionary Hardening & Cache Revision Invalidation**: Switched rollout `skills`, `agents`, and `openCalls` maps to null-prototype dictionaries with `isSafeObjectKey` guards against prototype keys (`__proto__`, `constructor`, `prototype`), replaced `O(N^2)` candidate deduplication with bounded `Set` scanning, and added `parserRev: 2` on `RolloutAccumulator` so stale pre-0.5.0 caches cleanly rescan on upgrade.

## [v0.4.0] - 2026-12-01

### Added

- **Dynamic 2-4 Row Semantic Layout (`codex-cli 0.171-0.173` v1)**: Updated `renderMcpUiTree` baseline v1 to emit a root nested `{ type: "text", children }` container with `'\n'` hard line breaks and `' │ '` separators (zero nested `row`), collapsing cleanly to 2 rows when idle and hard-capping at Codex CLI's 4-row `FooterLayout` budget (`capStatuslineRows`).
- **Attention-Weighted Activity & Failure Tracking**: Added `ActivitySummary.agentsFailed`, prioritized tool frequency ordering (`running -> failed -> totalCount -> lastAtMs -> name`), and sorted active extension categories by attention weight (`running + failure -> running -> failure -> completed`, breaking ties `Agents > Skills > MCPs`).

### Changed

- **Active-Only Statusline Counts & Zero-Call Hiding**: Statusline surfaces (`S1 MCP UiTree`, `S2 compact`, `S3 tmux`) hide idle zero-call Skills and MCP servers and display active-only counts (`✓ Skills (1): code-review`, `◐ MCPs (1): ...`), while `S4 Inspector` and `S5 Markdown` retain full loaded/mounted inventory (`invoked/total`).
- **v2 Multi-Row Budget Lock & `S2 compact` Parity**: Locked v2 (`codex-cli >= 0.174.0`) multi-row `col` children to `wrap: "nowrap"` so narrow terminals never wrap earlier rows and push row 4 off the footer (single-row presets such as `zen` keep `wrap: "wrap"`); split `S2 compact` activity output into dedicated tool and extension rows (`renderActivityLines`) aligned with `S1`.
- **Unified Left-Aligned Status Icons & Color Parity**: Standardized category prefixes (`◐`, `✗`, `✓`) across ANSI, tmux, and `UiTree`, aligned `UiTree` category header color priority (`running -> yellow` before `failure -> red`) with ANSI, and extracted `src/render/surfaces/mcp-uitree-activity.ts` to keep rendering modules under the 500-line ceiling.

### Fixed

- **MCP Plain Summary, `agents` Preset & Cap Boundary**: Forwarded `MAX_PLAIN_SUMMARY_INLINE_ITEMS` (`12`) through `renderPlainStatuslineSummary` (`tools/call`) to both activity rows and detail lines (including the `agents` preset), aligned `buildDetailLineChildren('tools')` frequency aggregation with `S3 tmux`, and trimmed dangling trailing `'\n'` leaves when `sanitizeNode` truncates under Codex decode caps.

## [v0.3.1] - 2026-11-29

### Fixed

- **MCP `UiTree` Inline Spacing (`codex-cli 0.172+`)**: Replaced `row({ gap: 0 })` wrappers around styled **Inline Segment** nodes (`model`, `git`, `duration`, `perf`, `context`, `quota`, `cost`) and activity items with nested `{ type: "text", children }` containers so inter-span spaces stay inside a single Codex `InlineText` stream instead of being stripped at `row` child boundaries; updated the tools container to `row({ gap: 1, wrap: "wrap" })` with non-trailing `' |'` separators and standalone `(+N)` overflow nodes.
- **Contract Tests & Host Docs**: Added a Codex `prepare.rs`/`text.rs` `InlineText` logical whitespace simulator (`renderCodexUiTreeText`) and `assertNoZeroGapRow` structural guard across `tests/mcp-uitree-contract.test.ts` and `tests/surface-parity.test.ts`, and documented the `row` vs nested `text` whitespace contract in `docs/host-contracts.md`.

## [v0.3.0] - 2026-11-29

### Added

- **Session Duration (`◷`)**: Added `duration` inline segment (`◷ <1m` / `◷ 2m` / `◷ 10h 35m` / `◷ 2d 4h`) sourced from the already-read 4 KiB rollout prefix (`session_meta.timestamp`), rollout filename / SQLite `created_at`, and MCP first-seen cold-start fallback.
- **Workspace Folder + Compact Git & Stash Flags**: Rendered workspace folder name alongside `git:(branch flags ↑↓)` (`codex-hud git:(main +!?$ ↑1)`) with `--show-stash` support in non-locking Git collection.
- **Quota Countdown & Depletion Pace Forecast**: Restored `QuotaPaceForecast` across all 5 surfaces (`5h: 76% left (3h15m) | 7d: 42% left (4d7h · ~0% 1d23h)`, `(reset)` when expired, omitting parens at `100%`).

### Changed

- **Unified `agy-hud`-Aligned Visual Styling across 5 Surfaces**: Added bracketed model capsule with effort-tier glyphs (`[model ◕ high]`), aligned performance capsule (`52.4 token/s · TTFT 2.5s · Cache 98%`), added 10-cell color-coded `Context █░░░░░░░░░ % (used/window)` bar on MCP `UiTree` (v1 & v2), ANSI, tmux, Inspector, and Markdown, and upgraded activity icons (`◐`/`✓`/`✗`) and `×N` call frequencies (preserving `(!N)` failure counts even while a tool is also running).
- **Compact `UiTree` Node Budget**: Merged adjacent metadata/separator nodes in `renderMcpUiTree` so even high-load 12-tool + 5-badge + dual-ETA layouts remain safely below Codex CLI's 256-node cap without clipping trailing categories.

### Removed / Breaking (pre-1.0)

- **SDK & Config Notes**: Removed `TimezoneOffsetResolver`, `SnapshotViewModelOptions`, `ResolvedQuotaWindow.resetLabel`, and `RuntimeContext.utcOffsetMinutes` in favor of relative quota countdowns and depletion pace ETA; expanded `RawGitState` with `deleted`, `renamed`, `conflicted`, and `stash` counts. Users with an existing customized `hud-config.json` from `v0.2.0` can run `codex-hud configure --preset full` (or add `duration` to `segments`) to enable `◷` session duration.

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
