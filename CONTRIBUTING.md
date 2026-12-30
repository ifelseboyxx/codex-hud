# Contributing to `codex-hud`

Thank you for your interest in contributing to `codex-hud`.

## Prerequisites

- Node.js `^22.20.0 || >=24.0.0`
- `pnpm@11.11.0` (Corepack recommended)

## Development Workflow

```bash
pnpm install --frozen-lockfile
pnpm verify        # runs lint, format:check, typecheck, validate (14 gates), build, dist:check, test
pnpm check:fast    # fast static loop during iteration
pnpm verify:fix    # auto-format with oxfmt and run full verify
```

## Architecture & Engineering Guardrails

1. **Zero external runtime dependencies**: Keep `package.json` `dependencies` and `optionalDependencies` empty.
2. **Directory-driven layer DAG (`GRAPH-01..03`)**:
   - `src/domain/**`: 100% pure (zero Node I/O, zero `process.*`, zero `Date.now()` or zero-arg `new Date()`).
   - `src/platform/**`: OS/FS/Lock/SQLite deep modules receiving explicit `RuntimeContext`.
   - `src/collectors/**`: Strictly read-only on `Codex Home`; raw FS mutators forbidden (`AST-03`).
   - `src/render/**`: 100% transitively pure across all 7 Line Modules and 5 parity surfaces.
   - `src/mcp/**` and `src/cli/**`: Strictly independent (zero cross-edges).
3. **Single Source of Truth**: Define Line Modules, Inline Segments, Presets, and Config fields strictly once in `src/domain/schema.ts`.
4. **Maintainability limits (`MAINT-01..02`)**: Keep files `<= 500` lines, comment ratio `< 25%`, zero pictographic emoji, unit tests in sibling `__tests__/`, integration/security tests in top-level `tests/`.
5. **`main` never tracks `dist/`** ([ADR-0001](docs/adr/0001-keep-dist-off-main-use-plugin-dist.md)).
6. **Commits**: Follow `.commitlintrc.cjs` (`<type>(<scope>): <subject>`).
7. **Review standards**: Read [CODING_STANDARDS.md](CODING_STANDARDS.md), [GLOSSARY.md](GLOSSARY.md), and [docs/architecture.md](docs/architecture.md) before opening a PR.
