# Parallel Agent Worktree Workflow

`codex-hud` is structured so 2 to 4 agents can implement features concurrently in isolated `git worktree` checkouts with near-zero merge conflicts.

## Structural Rules That Enable Parallelism

1. **No `dist/` on `main`** (ADR-0001): feature worktrees never touch compiled bundles.
2. **Directory === Layer**: adding a file under `src/domain/`, `src/platform/`, `src/collectors/`, `src/render/`, `src/mcp/`, or `src/cli/` requires zero edits to architecture allowlists.
3. **One File Per Line Module / Command / Security Suite**: `src/render/lines/<id>.ts`, `src/cli/commands/<cmd>.ts`, and `tests/security-<topic>.test.ts` prevent tail-append merge conflicts.
4. **Contract-First Sub-Waves**: land Layer 0 schemas and shared interfaces in a small `a` sub-wave before fanning out parallel `b` and `c` worktrees.

## Per-Worktree Loop

1. Create an isolated worktree from clean `main`.
2. Write baseline tests (with positive controls for every blocking guard) before implementation.
3. Implement strictly within the assigned file set; run `pnpm verify` (zero errors, zero warnings).
4. Delete any superseded code or dead exports in the same batch (never leave old and new implementations side-by-side).
5. Hand off for independent review before integrating into `main`.
