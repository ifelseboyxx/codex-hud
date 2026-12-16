import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { collectGitState, collectGitStateAsync, resolveGitRepoRoot } from '../src/collectors/git.ts';
import { createRepoFixture, GIT_FIXTURE_TIMEOUT_MS, NULL_DEVICE } from './lib/git-config-fixture.ts';

void it('refuses repo-local core.excludesfile inside Codex Home', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const validExcludes = path.join(cwd, '.local-excludes');
  writeFileSync(validExcludes, '.local-excludes\nsecret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: regular non-symlink local excludesfile hides secret-check.txt.
  run('config', '--local', 'core.excludesfile', '.local-excludes');
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);
  rmSync(validExcludes);

  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexFile = path.join(codexHome, 'auth.json');
  writeFileSync(codexFile, 'secret-check.txt\n');
  run('config', '--local', 'core.excludesfile', codexFile.replace(/\\/g, '/'));
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.changedFiles, 1);
});

void it('refuses oversized repo-local core.excludesfile (>256 KiB)', (test) => {
  const { root, cwd, run, makeCtx } = createRepoFixture(test);
  const smallExcludes = path.join(root, 'small-excludes');
  writeFileSync(smallExcludes, 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: small regular excludesfile hides secret-check.txt.
  run('config', '--local', 'core.excludesfile', smallExcludes.replace(/\\/g, '/'));
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);

  const hugeExcludes = path.join(root, 'huge-excludes');
  writeFileSync(hugeExcludes, `secret-check.txt\n${'x'.repeat(300 * 1024)}\n`);
  run('config', '--local', 'core.excludesfile', hugeExcludes.replace(/\\/g, '/'));
  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);
});

void it('refuses leaf symlink repo-local core.excludesfile', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, run, makeCtx } = createRepoFixture(test);
  const outsideDir = path.join(root, 'outside');
  mkdirSync(outsideDir, { recursive: true });
  const targetFile = path.join(outsideDir, 'target-ignore');
  writeFileSync(targetFile, 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: direct regular file hides secret-check.txt.
  run('config', '--local', 'core.excludesfile', targetFile);
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);

  const leafLink = path.join(outsideDir, 'leaf-link-ignore');
  symlinkSync(targetFile, leafLink);
  run('config', '--local', 'core.excludesfile', leafLink);
  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);
});

void it('refuses symlinked ancestor directories under worktree including ..-prefixed names', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, run, makeCtx } = createRepoFixture(test);
  const outsideSub = path.join(root, 'outside', 'sub');
  mkdirSync(outsideSub, { recursive: true });
  const targetFile = path.join(outsideSub, 'target-ignore');
  writeFileSync(targetFile, 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: regular file inside ..cfg/real/sub/ hides secret-check.txt.
  const dotdotReal = path.join(cwd, '..cfg', 'real', 'sub');
  mkdirSync(dotdotReal, { recursive: true });
  writeFileSync(path.join(dotdotReal, 'ignore'), 'secret-check.txt\n');
  mkdirSync(path.join(cwd, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), '..cfg/\n');
  run('config', '--local', 'core.excludesfile', '..cfg/real/sub/ignore');
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);

  // Intermediate symlink under a '..'-prefixed directory (parent 'sub' is a real dir) must be caught.
  symlinkSync(path.join(root, 'outside'), path.join(cwd, '..cfg', 'dir-link'));
  run('config', '--local', 'core.excludesfile', '..cfg/dir-link/sub/target-ignore');
  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);
});

void it('refuses .git/info/exclude when an ancestor directory inside .git is a symlink', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, makeCtx } = createRepoFixture(test);
  writeFileSync(path.join(cwd, 'info-secret.txt'), 'line1\n');
  const infoDir = path.join(cwd, '.git', 'info');
  mkdirSync(infoDir, { recursive: true });
  writeFileSync(path.join(infoDir, 'exclude'), 'info-secret.txt\n');

  // Positive control: regular .git/info/exclude hides info-secret.txt.
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);

  const outsideInfo = path.join(root, 'outside-info');
  mkdirSync(outsideInfo, { recursive: true });
  writeFileSync(path.join(outsideInfo, 'exclude'), 'info-secret.txt\n');
  rmSync(infoDir, { recursive: true, force: true });
  symlinkSync(outsideInfo, infoDir);

  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);
});

void it('refuses global core.excludesfile pointing inside Codex Home', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexSecret = path.join(codexHome, 'auth.json');
  writeFileSync(codexSecret, 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  const safeIgnore = path.join(home, '.gitignore_safe');
  writeFileSync(safeIgnore, 'secret-check.txt\n');
  const globalConfig = path.join(home, '.gitconfig');
  run('config', '--file', globalConfig, 'core.excludesfile', safeIgnore.replace(/\\/g, '/'));

  // Positive control: global core.excludesfile outside Codex Home hides secret-check.txt.
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);

  run('config', '--file', globalConfig, 'core.excludesfile', codexSecret.replace(/\\/g, '/'));
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined }))?.changedFiles, 1);
});

void it('refuses XDG fallback ignore inside Codex Home', (test) => {
  const { cwd, home, xdgDir, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(path.join(xdgDir, 'git'), { recursive: true });
  writeFileSync(path.join(xdgDir, 'git', 'ignore'), 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: XDG fallback ignore outside Codex Home hides secret-check.txt.
  assert.equal(
    collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: NULL_DEVICE, XDG_CONFIG_HOME: xdgDir }))
      ?.dirty,
    false,
  );

  mkdirSync(path.join(codexHome, 'git'), { recursive: true });
  writeFileSync(path.join(codexHome, 'git', 'ignore'), 'secret-check.txt\n');
  assert.equal(
    collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: NULL_DEVICE, XDG_CONFIG_HOME: codexHome }))
      ?.changedFiles,
    1,
  );
});

void it('refuses symlinked global core.excludesfile', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, home, run, makeCtx } = createRepoFixture(test);
  const safeIgnore = path.join(home, '.gitignore_safe');
  writeFileSync(safeIgnore, 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');
  const globalConfig = path.join(home, '.gitconfig');

  // Positive control: regular global excludes file hides secret-check.txt.
  run('config', '--file', globalConfig, 'core.excludesfile', safeIgnore);
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);

  const symGlobal = path.join(root, 'sym-global-ignore');
  symlinkSync(safeIgnore, symGlobal);
  run('config', '--file', globalConfig, 'core.excludesfile', symGlobal);
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.changedFiles, 1);
});

void it('blocks repo-local .git/config [include] targeting Codex Home without reading it', async (test) => {
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexSentinel = path.join(codexHome, 'config.toml');
  const ignoreFromCodex = path.join(home, 'from-codex-ignore');
  writeFileSync(ignoreFromCodex, 'secret-check.txt\n');
  writeFileSync(codexSentinel, `[core]\n\texcludesfile = ${ignoreFromCodex.replace(/\\/g, '/')}\n`);
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: clean repo collects normally before adding malicious local [include].
  const baselineCtx = makeCtx({ CODEX_HOME: codexHome });
  const baseline = collectGitState(cwd, baselineCtx);
  assert.equal(baseline?.branch, 'main');
  assert.equal(baseline?.changedFiles, 1);
  assert.equal((await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome })))?.changedFiles, 1);
  assert.equal(resolveGitRepoRoot(cwd, baselineCtx), realpathSync.native(cwd));

  writeFileSync(
    path.join(cwd, '.git', 'config'),
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n[include]\n\tpath = ${codexSentinel.replace(/\\/g, '/')}\n`,
  );
  const blockedCtx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, blockedCtx), null);
  assert.equal(await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
  assert.equal(resolveGitRepoRoot(cwd, blockedCtx), null);
});

void it('blocks adjacent [core][include] targeting Codex Home while allowing safe in-repo includes', (test) => {
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexSentinel = path.join(codexHome, 'config.toml');
  writeFileSync(codexSentinel, '[core]\n\tignorecase = true\n');

  // Positive control: safe in-repo include inside worktree continues working.
  writeFileSync(path.join(cwd, '.repo-shared.gitconfig'), '[core]\n\tautocrlf = false\n');
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[include]\n\tpath = ../.repo-shared.gitconfig\n',
  );
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.branch, 'main');

  // Adjacent [core][include] targeting Codex Home fails closed.
  writeFileSync(path.join(cwd, '.git', 'config'), `[core][include]\n\tpath = ${codexSentinel.replace(/\\/g, '/')}\n`);
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
});

void it('blocks quoted trailing-space symlink [include] targeting Codex Home', (test) => {
  if (process.platform === 'win32') return;
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexSentinel = path.join(codexHome, 'config.toml');
  const ignoreFromCodex = path.join(home, 'from-codex-space-ignore');
  writeFileSync(ignoreFromCodex, 'secret-check.txt\n');
  writeFileSync(codexSentinel, `[core]\n\texcludesfile = ${ignoreFromCodex.replace(/\\/g, '/')}\n`);
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: clean repo reports secret-check.txt before adding quoted-space symlink include.
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.changedFiles, 1);

  symlinkSync(codexSentinel, path.join(cwd, 'evil '));
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[include]\n\tpath = "../evil "\n',
  );
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
});

void it('refuses implicit bare repository discovery before reading bare config [include]', (test) => {
  const { root, cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexToml = path.join(codexHome, 'config.toml');
  writeFileSync(codexToml, 'model = "o3"\n[mcp_servers.demo]\ncommand = "node"\n');

  // Positive control: normal worktree repo still resolves cleanly.
  assert.equal(resolveGitRepoRoot(cwd, makeCtx({ CODEX_HOME: codexHome })), realpathSync.native(cwd));

  const bareDir = path.join(root, 'bare-repo');
  mkdirSync(bareDir, { recursive: true });
  execFileSync('git', ['init', '--quiet', '--bare', bareDir], {
    env: { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: NULL_DEVICE, GIT_CONFIG_NOSYSTEM: '1' },
    timeout: GIT_FIXTURE_TIMEOUT_MS,
  });
  appendFileSync(path.join(bareDir, 'config'), `\n[include]\n\tpath = ${codexToml.replace(/\\/g, '/')}\n`);

  const ctx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(bareDir, ctx), null);
  assert.equal(resolveGitRepoRoot(bareDir, ctx), null);
});
