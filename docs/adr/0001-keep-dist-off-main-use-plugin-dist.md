# ADR-0001: Keep `dist/` Off `main` and Publish Prebuilt Plugins via `plugin-dist`

- **Status**: Accepted (2026-11-28)

## Context

`agy-hud` tracks compiled `dist/*.mjs` bundles directly on `main` so `agy plugin install <git-url>` works without a build step. That design causes unavoidable merge conflicts on every concurrent feature branch, creating a major bottleneck when multiple agents work in parallel `git worktree` checkouts.

Codex CLI's official `codex plugin marketplace add <owner/repo> --ref <ref>` supports pinning a dedicated release branch, and `npm` packages build `dist/` cleanly in `prepack`.

## Decision

1. Keep `dist/` gitignored and untracked on `main` (enforced by `PKG-01`).
2. Ship zero-build runtime bundles through two automated release channels:
   - `npm` packages (`prepack` runs `pnpm build && pnpm dist:check`) for `codex-hud` and `codex-hud-mcp`.
   - A CI-managed `plugin-dist` release branch (plus GitHub Release tarballs) containing verified prebuilt `dist/` alongside `.agents/plugins/marketplace.json`, `.codex-plugin/plugin.json`, `.mcp.json`, and `skills/codex-hud/`.

## Consequences

- Parallel feature worktrees on `main` never collide on minified bundles.
- Plugin users install verified release snapshots via `codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist` and `codex plugin add codex-hud@codex-hud`, trading one `--ref plugin-dist` flag for zero-conflict development and immutable release stability.
