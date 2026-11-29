# ADR-0002: Single `SnapshotViewModel` Driving Native MCP `UiTree` and External Companion Surfaces

- **Status**: Accepted (2026-11-28)

## Context

Codex CLI `0.171+` ships an official experimental MCP **Statusline Provider** (`tui_extensions_statusline`), while older versions, restricted enterprise environments, and users already running another provider (such as `yetone/magpie`) need an external terminal view. Building separate telemetry pipelines for native and external modes causes metric drift and duplicate maintenance.

## Decision

Route both native MCP `StatuslineState` + async background enrichment and passive rollout discovery into one canonical `SessionState` -> `buildSnapshotViewModel` pipeline in `src/domain/`, consumed by all five pure parity surfaces (`mcp-uitree`, `ansi-bar`, `tmux-bar`, `inspector`, `markdown`). Provide a default `supplement` preset on external surfaces so they complement the built-in Codex footer without duplicating items.

## Consequences

- Every metric rule, quota reset-time formatting, compaction guard, and cache-anomaly filter lives in one place (`src/domain/`).
- All five surfaces remain numerically identical under `tests/surface-parity.test.ts`.
- Users can adopt native MCP immediately or run side-by-side with `magpie` without conflict.
