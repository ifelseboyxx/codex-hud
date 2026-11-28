# Coding Standards

Review-stage judgement standards for `codex-hud` (complementing `pnpm verify` and its 14 machine-enforced gates).

## Security & Filesystem Boundaries

- **Positive controls on blocking tests**: Every test verifying that an attack vector or invalid state is blocked (`null`, `0`, or throw) must first assert that the baseline valid payload succeeds before introducing the attack vector.
- **`lstat` vs `stat` discipline**: Reserve symlink-refusing `lstat` + `O_NOFOLLOW | O_NONBLOCK` + `fstat` for every security boundary (Codex Home rollouts, SQLite DBs/sidecars, Hud Home caches, backups, locks, and `hooks.json`). Only use symlink-following `stat` where intentional developer link installs require it.
- **Zero-write Codex Home hot path**: Any test exercising HUD render, `watch`, `bar`, `tmux`, `snapshot`, or `mcp-statusline` must assert zero directory/file mutations inside the isolated Codex Home fixture (including closed-writer WAL and `DELETE`-mode `-journal` SQLite cases).

## Deep Modules, SSOT & Sunset Discipline

- **Deletion Test**: Every module or seam must hide substantial complexity behind a small stable interface. Do not add shallow forwarding wrappers or single-adapter speculative generics.
- **Single Source of Truth**: Define Line Modules (including `requiredCollectors`), Inline Segments, Presets, and Config fields strictly once in `src/domain/schema.ts`. Never duplicate schema lists in CLI parsers, TUI renderers, or collectors.
- **Compatibility sunset tag**: Start clean at persistence `v: 1`. Any post-`v1.0` compatibility branch must carry `@compat(since: "vX.Y.Z", removeWhen: "<condition>")` and an explicit removal test.

## Concurrency, Parity & Test Granularity

- **5-surface parity**: All five user-facing surfaces (Native MCP `UiTree`, ANSI bar, tmux bar, Watch/Popup inspector, OSC 8 Markdown) render one canonical `SnapshotViewModel` and must stay numerically identical on one shared fixture (`tests/surface-parity.test.ts`).
- **One behavior per `it`**: Keep unit tests (`__tests__/`) focused on one behavior and one failure path (`<= 500ms`), and keep integration/security tests (`tests/`) to one end-to-end invariant (`~2s`), releasing child-process locks in `try/finally`.
- **Cross-platform portability**: Move (`renameSync`) original directories aside before recreating paths in `dev/ino` guard tests so Linux ext4 cannot recycle the freed inode; isolate both `HOME` and `USERPROFILE` when testing path resolution; pass explicit `timeoutMs` on live subprocess tests.
- **Describe boundaries, not caller lists**: Keep `docs/architecture.md` focused on layer seams and contracts rather than enumerating individual consumer filenames that drift during refactors.
