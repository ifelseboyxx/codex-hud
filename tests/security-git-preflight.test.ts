import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

import { countUntrackedLines } from '../src/collectors/git-untracked.ts';
import { collectGitState, collectGitStateAsync, resolveGitRepoRoot } from '../src/collectors/git.ts';
import { createRepoFixture, NULL_DEVICE } from './lib/git-config-fixture.ts';

void it('blocks line-continuation section spoofing in local .git/config [include]', (test) => {
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexFile = path.join(codexHome, 'config.toml');
  writeFileSync(codexFile, '[user]\n\tname = codex\n');

  // Positive control: normal repo collects cleanly across all tested entries before spoofed continuation.
  const baselineCtx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, baselineCtx)?.branch, 'main');
  assert.equal(resolveGitRepoRoot(cwd, baselineCtx), realpathSync.native(cwd));

  writeFileSync(
    path.join(cwd, '.git', 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tbare = false',
      '[include]',
      '\tother = 1\\',
      '[core]',
      `\tpath = ${codexFile.replace(/\\/g, '/')}`,
      '',
    ].join('\n'),
  );

  const ctx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, ctx), null);
  assert.equal(resolveGitRepoRoot(cwd, ctx), null);
});

void it('blocks lexical symlink/.. collapse in local .git/config [include]', (test) => {
  if (process.platform === 'win32') return;
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const codexSub = path.join(codexHome, 'sub');
  mkdirSync(codexSub, { recursive: true });
  writeFileSync(path.join(codexHome, 'config.toml'), '[user]\n\tname = codex\n');

  // Positive control: normal repo collects cleanly across all tested entries before adding symlink/.. traversal.
  const baselineCtx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, baselineCtx)?.branch, 'main');
  assert.equal(resolveGitRepoRoot(cwd, baselineCtx), realpathSync.native(cwd));

  symlinkSync(codexSub, path.join(cwd, '.git', 'link'));
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    ['[core]', '\trepositoryformatversion = 0', '\tbare = false', '[include]', '\tpath = link/../config.toml', ''].join(
      '\n',
    ),
  );

  const ctx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, ctx), null);
  assert.equal(resolveGitRepoRoot(cwd, ctx), null);
});

void it('blocks core.worktree redirecting into Codex Home or parent directory', async (test) => {
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(path.join(codexHome, 'secret.txt'), 'line1\nline2\nline3\n');

  // Positive control: normal repo reports clean worktree across sync, async, and root resolution.
  const baselineCtx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, baselineCtx)?.dirty, false);
  assert.equal((await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome })))?.dirty, false);
  assert.equal(resolveGitRepoRoot(cwd, baselineCtx), realpathSync.native(cwd));

  writeFileSync(
    path.join(cwd, '.git', 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tbare = false',
      `\tworktree = ${codexHome.replace(/\\/g, '/')}`,
      '',
    ].join('\n'),
  );

  const blockedCtx = makeCtx({ CODEX_HOME: codexHome });
  assert.equal(collectGitState(cwd, blockedCtx), null);
  assert.equal(await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
  assert.equal(resolveGitRepoRoot(cwd, blockedCtx), null);

  // Redirecting core.worktree to a parent directory containing Codex Home also fails closed.
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    ['[core]', '\trepositoryformatversion = 0', '\tbare = false', `\tworktree = ${home.replace(/\\/g, '/')}`, ''].join(
      '\n',
    ),
  );
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
  assert.equal(resolveGitRepoRoot(cwd, makeCtx({ CODEX_HOME: codexHome })), null);

  // Defensive fence in countUntrackedLines blocks Codex Home directly (positive control first).
  writeFileSync(path.join(cwd, 'safe-untracked.txt'), 'a\nb\n');
  assert.equal(countUntrackedLines(cwd, ['safe-untracked.txt'], process.platform, codexHome), 2);
  assert.equal(countUntrackedLines(codexHome, ['secret.txt'], process.platform, codexHome), 0);
  assert.equal(countUntrackedLines(home, ['.codex/secret.txt'], process.platform, codexHome), 0);
});

void it('blocks host gitconfig sources referencing Codex Home before spawning git', async (test) => {
  const { cwd, home, xdgDir, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });
  const codexFile = path.join(codexHome, 'config.toml');
  writeFileSync(codexFile, '[user]\n\tname = codex\n');

  // Positive control: clean host config collects normally across sync, async, and root resolution.
  const safeCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined });
  assert.equal(collectGitState(cwd, safeCtx)?.branch, 'main');
  assert.equal(
    (await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined })))?.branch,
    'main',
  );
  assert.equal(resolveGitRepoRoot(cwd, safeCtx), realpathSync.native(cwd));

  // Direct GIT_CONFIG_GLOBAL into Codex Home fails closed.
  const directGlobalCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: codexFile });
  assert.equal(collectGitState(cwd, directGlobalCtx), null);
  assert.equal(await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: codexFile })), null);
  assert.equal(resolveGitRepoRoot(cwd, directGlobalCtx), null);

  // Direct GIT_CONFIG_SYSTEM into Codex Home fails closed when NOSYSTEM is unset.
  const directSystemCtx = makeCtx({
    CODEX_HOME: codexHome,
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_CONFIG_SYSTEM: codexFile,
    GIT_CONFIG_NOSYSTEM: undefined,
  });
  assert.equal(collectGitState(cwd, directSystemCtx), null);
  assert.equal(resolveGitRepoRoot(cwd, directSystemCtx), null);

  // ~/.gitconfig [include] targeting Codex Home fails closed even for non-allowlisted keys.
  writeFileSync(path.join(home, '.gitconfig'), `[include]\n\tpath = ${codexFile.replace(/\\/g, '/')}\n`);
  const homeIncludeCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined });
  assert.equal(collectGitState(cwd, homeIncludeCtx), null);
  assert.equal(resolveGitRepoRoot(cwd, homeIncludeCtx), null);

  // $XDG_CONFIG_HOME/git/config [includeIf] targeting Codex Home via ~/ fails closed.
  writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = safe\n');
  mkdirSync(path.join(xdgDir, 'git'), { recursive: true });
  writeFileSync(path.join(xdgDir, 'git', 'config'), '[includeIf "gitdir:/"]\n\tpath = ~/.codex/config.toml\n');
  const xdgIncludeCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined, XDG_CONFIG_HOME: xdgDir });
  assert.equal(collectGitState(cwd, xdgIncludeCtx), null);
  assert.equal(resolveGitRepoRoot(cwd, xdgIncludeCtx), null);
});

void it('allows valid shared include DAGs while rejecting real include cycles', (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);
  writeFileSync(path.join(cwd, 'shared.gitconfig'), '[core]\n\tautocrlf = false\n');
  writeFileSync(path.join(cwd, 'a.gitconfig'), '[include]\n\tpath = shared.gitconfig\n');
  writeFileSync(path.join(cwd, 'b.gitconfig'), '[include]\n\tpath = shared.gitconfig\n');
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tbare = false',
      '[include]',
      '\tpath = ../a.gitconfig',
      '\tpath = ../b.gitconfig',
      '',
    ].join('\n'),
  );

  // Valid diamond DAG succeeds.
  assert.equal(collectGitState(cwd, makeCtx())?.branch, 'main');

  // Real cycle (a -> b -> a) fails closed.
  writeFileSync(path.join(cwd, 'a.gitconfig'), '[include]\n\tpath = b.gitconfig\n');
  writeFileSync(path.join(cwd, 'b.gitconfig'), '[include]\n\tpath = a.gitconfig\n');
  assert.equal(collectGitState(cwd, makeCtx()), null);
});

void it('enforces pre-flight total file count budget', (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);

  // Positive control: baseline repo succeeds before exceeding total file count.
  assert.equal(collectGitState(cwd, makeCtx())?.branch, 'main');

  const lines = ['[core]', '\trepositoryformatversion = 0', '\tbare = false', '[include]'];
  for (let i = 0; i < 40; i += 1) {
    const fileName = `inc-${String(i)}.gitconfig`;
    writeFileSync(path.join(cwd, fileName), '[core]\n\tautocrlf = false\n');
    lines.push(`\tpath = ../${fileName}`);
  }
  writeFileSync(path.join(cwd, '.git', 'config'), `${lines.join('\n')}\n`);
  assert.equal(collectGitState(cwd, makeCtx()), null);
});

void it('enforces pre-flight total byte budget across included config files', (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);
  const chunk = `# ${'a'.repeat(220 * 1024)}\n[core]\n\tautocrlf = false\n`;
  const lines = ['[core]', '\trepositoryformatversion = 0', '\tbare = false', '[include]'];
  for (let i = 0; i < 4; i += 1) {
    const fileName = `big-${String(i)}.gitconfig`;
    writeFileSync(path.join(cwd, fileName), chunk);
    lines.push(`\tpath = ../${fileName}`);
  }
  writeFileSync(path.join(cwd, '.git', 'config'), `${lines.join('\n')}\n`);

  // Positive control: 4 x 220 KiB (~880 KiB) stays within the 1 MiB total budget.
  assert.equal(collectGitState(cwd, makeCtx())?.branch, 'main');

  writeFileSync(path.join(cwd, 'big-4.gitconfig'), chunk);
  lines.push('\tpath = ../big-4.gitconfig');
  writeFileSync(path.join(cwd, '.git', 'config'), `${lines.join('\n')}\n`);
  assert.equal(collectGitState(cwd, makeCtx()), null);
});

void it('fails closed on EACCES included config without throwing', async (test) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  const { cwd, makeCtx } = createRepoFixture(test);
  const restrictedDir = path.join(cwd, 'restricted');
  mkdirSync(restrictedDir, { recursive: true });
  writeFileSync(path.join(restrictedDir, 'inc.gitconfig'), '[core]\n\tautocrlf = false\n');
  writeFileSync(
    path.join(cwd, '.git', 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tbare = false',
      '[include]',
      '\tpath = ../restricted/inc.gitconfig',
      '',
    ].join('\n'),
  );

  // Positive control: readable included config succeeds across sync, async, and root resolution.
  assert.equal(collectGitState(cwd, makeCtx())?.branch, 'main');
  assert.equal((await collectGitStateAsync(cwd, makeCtx()))?.branch, 'main');
  assert.equal(resolveGitRepoRoot(cwd, makeCtx()), realpathSync.native(cwd));

  chmodSync(restrictedDir, 0o000);
  try {
    assert.equal(collectGitState(cwd, makeCtx()), null);
    assert.equal(await collectGitStateAsync(cwd, makeCtx()), null);
    assert.equal(resolveGitRepoRoot(cwd, makeCtx()), null);
  } finally {
    chmodSync(restrictedDir, 0o700);
  }
});

void it('respects pre-aborted AbortSignal in async collection', async (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  const activeController = new AbortController();
  assert.equal((await collectGitStateAsync(cwd, makeCtx(), activeController.signal))?.changedFiles, 1);

  const abortedController = new AbortController();
  abortedController.abort();
  assert.equal(await collectGitStateAsync(cwd, makeCtx(), abortedController.signal), null);
});

void it('refuses symlink/.. Codex Home escape and indirect parent-symlink bypass in core.excludesfile', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, home, run, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const codexSub = path.join(codexHome, 'sub');
  const extDir = path.join(root, 'ext');
  const realParent = path.join(root, 'real-parent');
  mkdirSync(codexSub, { recursive: true });
  mkdirSync(extDir, { recursive: true });
  mkdirSync(path.join(realParent, 'sub'), { recursive: true });
  writeFileSync(path.join(codexHome, 'target'), 'secret-check.txt\n');
  writeFileSync(path.join(extDir, 'target'), 'secret-check.txt\n');
  writeFileSync(path.join(realParent, 'target'), 'secret-check.txt\n');
  writeFileSync(path.join(cwd, 'secret-check.txt'), 'line1\n');

  // Positive control: direct regular file hides secret-check.txt.
  run('config', '--local', 'core.excludesfile', path.join(extDir, 'target'));
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.dirty, false);

  // Even when extDir/target exists, extDir/link/../target must follow link into Codex Home and fail closed.
  symlinkSync(codexSub, path.join(extDir, 'link'));
  run('config', '--local', 'core.excludesfile', `${extDir}/link/../target`);
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.changedFiles, 1);

  // parent-link/sub/../target must still be caught as a direct-parent symlink.
  symlinkSync(realParent, path.join(extDir, 'parent-link'));
  run('config', '--local', 'core.excludesfile', `${extDir}/parent-link/sub/../target`);
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.changedFiles, 1);
});

void it('blocks host ~/link/.. collapse into Codex Home', (test) => {
  if (process.platform === 'win32') return;
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const codexSub = path.join(codexHome, 'sub');
  mkdirSync(codexSub, { recursive: true });
  writeFileSync(path.join(codexHome, 'config.toml'), '[user]\n\tname = codex\n');

  // Positive control: clean host config collects normally.
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined }))?.branch, 'main');

  symlinkSync(codexSub, path.join(home, 'hlink'));
  writeFileSync(path.join(home, '.gitconfig'), '[include]\n\tpath = ~/hlink/../config.toml\n');
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined })), null);
});

void it('blocks invalid non-UTF-8 bytes in local .git/config instead of lossy decoding', (test) => {
  const { cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  mkdirSync(codexHome, { recursive: true });

  // Positive control: valid UTF-8 local config collects normally.
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome }))?.branch, 'main');

  writeFileSync(
    path.join(cwd, '.git', 'config'),
    Buffer.from('[core]\n\trepositoryformatversion = 0\n\tbare = false\n[include]\n\tpath = \xff\n', 'latin1'),
  );
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome })), null);
});

void it('allows symlinked host dotfiles gitconfig outside Codex Home while blocking symlinks into Codex Home', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const dotfiles = path.join(root, 'dotfiles');
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(dotfiles, { recursive: true });
  const safeGitconfig = path.join(dotfiles, 'gitconfig');
  const safeIgnore = path.join(dotfiles, 'gitignore');
  writeFileSync(safeIgnore, 'dotfile-ignored.txt\n');
  writeFileSync(safeGitconfig, `[core]\n\texcludesfile = ${safeIgnore}\n`);
  writeFileSync(path.join(cwd, 'dotfile-ignored.txt'), 'line1\n');
  symlinkSync(safeGitconfig, path.join(home, '.gitconfig'));

  // Positive control: symlinked ~/.gitconfig -> ~/dotfiles/gitconfig continues working.
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);

  // Symlinked host gitconfig targeting Codex Home fails closed before Git opens it.
  const codexFile = path.join(codexHome, 'config.toml');
  writeFileSync(codexFile, '[user]\n\tname = codex\n');
  const evilLink = path.join(root, 'evil-global-gitconfig');
  symlinkSync(codexFile, evilLink);
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: evilLink })), null);
});
