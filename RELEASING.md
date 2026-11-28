# Releasing `codex-hud`

This runbook documents the release invariants, `plugin-dist` branch publication (ADR-0001), GitHub Repository Rulesets, and recovery procedures for `codex-hud`.

## Release Invariants

- **Single-segment SemVer tags only**: `vX.Y.Z` (or prerelease `vX.Y.Z-rc.N`).
- **`main` never tracks `dist/`** ([ADR-0001](docs/adr/0001-keep-dist-off-main-use-plugin-dist.md)): `dist/` is gitignored on `main` and enforced by `PKG-01`. Prebuilt bundles ship in:
  1. npm tarballs (built automatically in `prepack` via `pnpm build && pnpm dist:check`).
  2. The CI-managed `plugin-dist` branch (consumed by `codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist`).
  3. GitHub Release plugin tarballs (`codex-hud-vX.Y.Z-plugin.tar.gz`).
- **Single source of truth for notes**: Root `CHANGELOG.md` drives GitHub Release notes via `pnpm release notes <tag>`. Both `CHANGELOG.md` and release notes must contain zero pictographic emoji.
- **Version parity**: `package.json`, `.codex-plugin/plugin.json`, and the pushed tag `vX.Y.Z` must match identically (verified by `pnpm release verify-tag vX.Y.Z`).
- **Immutable public tags**: Never delete or force-repoint a published `v*` tag. Always fix forward with a new patch release.

## Standard Release Flow

1. Ensure `main` is clean and passes the full zero-warning verification suite:
   ```bash
   pnpm verify
   pnpm preview:svg
   ```
2. Bump versions consistently across `package.json`, `.codex-plugin/plugin.json`, `src/cli-entry.ts`, and `src/mcp/statusline-server.ts`, and finalize the `## [vX.Y.Z]` section in `CHANGELOG.md`.
3. Validate release metadata locally:
   ```bash
   pnpm release verify-tag vX.Y.Z
   pnpm release notes vX.Y.Z --with-install-header
   ```
4. Commit with Conventional Commits (`release(root): vX.Y.Z`), push `main`, and verify all 4-OS CI checks in `.github/workflows/ci.yml` pass.
5. Create and push the annotated tag to trigger `.github/workflows/release.yml`:
   ```bash
   git tag -a vX.Y.Z -m "release(root): vX.Y.Z"
   git push origin vX.Y.Z
   ```
6. Verify the `Release` workflow publishes both the prebuilt `plugin-dist` branch and the GitHub Release with attached plugin tarball.

## Recommended GitHub Repository Rulesets

1. **`main` branch ruleset**: Restrict deletions, block force pushes, require all 4 CI matrix checks (`Verify (ubuntu-latest, Node 22)`, `Verify (ubuntu-latest, Node 24)`, `Verify (macos-latest, Node 22)`, `Verify (windows-latest, Node 22)`).
2. **`v*` tag protection (two-ruleset split)**:
   - Ruleset 1 (Immutability): pattern `v*`, restrict updates, restrict deletions, block force pushes, empty bypass list.
   - Ruleset 2 (Creation gate): pattern `v*`, restrict creations, bypass list = repository admin.
3. **Immutable Releases**: Enable **Settings -> General -> Releases -> Enable release immutability**.
