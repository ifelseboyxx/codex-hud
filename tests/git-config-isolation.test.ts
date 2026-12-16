import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

import { collectGitState, collectGitStateAsync } from '../src/collectors/git.ts';
import { createRepoFixture, GIT_FIXTURE_TIMEOUT_MS, NULL_DEVICE } from './lib/git-config-fixture.ts';

void it('honors ~/.gitconfig core.excludesfile alongside .git/info/exclude', async (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalIgnore = path.join(home, '.gitignore_global');
  const globalConfig = path.join(home, '.gitconfig');
  writeFileSync(globalIgnore, '.npmrc\n');
  run('config', '--file', globalConfig, 'core.excludesfile', globalIgnore.replace(/\\/g, '/'));
  mkdirSync(path.join(cwd, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), 'info-ignored.txt\n');
  writeFileSync(path.join(cwd, '.npmrc'), 'line1\nline2\n');
  writeFileSync(path.join(cwd, 'info-ignored.txt'), 'ignored\n');

  // Positive control: disabled global config reports .npmrc (+2 lines) while still honoring .git/info/exclude.
  const withoutGlobal = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }));
  assert.equal(withoutGlobal?.changedFiles, 1);
  assert.equal(withoutGlobal?.diffAdded, 2);

  const syncClean = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  const asyncClean = await collectGitStateAsync(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  assert.equal(syncClean?.dirty, false);
  assert.equal(syncClean?.changedFiles, 0);
  assert.deepEqual(asyncClean, syncClean);
});

void it('honors ~/.config/git/ignore and $XDG_CONFIG_HOME/git/ignore fallback', (test) => {
  const { cwd, home, xdgDir, makeCtx } = createRepoFixture(test);
  mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
  writeFileSync(path.join(home, '.config', 'git', 'ignore'), 'home-xdg.local\n');
  writeFileSync(path.join(cwd, 'home-xdg.local'), 'a\nb\n');

  // Positive control: custom empty XDG_CONFIG_HOME does not load ~/.config/git/ignore.
  const withoutFallback = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE, XDG_CONFIG_HOME: xdgDir }));
  assert.equal(withoutFallback?.changedFiles, 1);

  const fromHomeDefault = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE, XDG_CONFIG_HOME: undefined }));
  assert.equal(fromHomeDefault?.dirty, false);

  mkdirSync(path.join(xdgDir, 'git'), { recursive: true });
  writeFileSync(path.join(xdgDir, 'git', 'ignore'), 'home-xdg.local\ncustom-xdg.local\n');
  writeFileSync(path.join(cwd, 'custom-xdg.local'), 'c\n');
  const fromCustomXdg = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE, XDG_CONFIG_HOME: xdgDir }));
  assert.equal(fromCustomXdg?.dirty, false);
});

void it('honors $XDG_CONFIG_HOME/git/config core.excludesfile', (test) => {
  const { root, cwd, xdgDir, run, makeCtx } = createRepoFixture(test);
  const xdgExcludes = path.join(root, 'xdg-excludes');
  mkdirSync(path.join(xdgDir, 'git'), { recursive: true });
  writeFileSync(xdgExcludes, 'xdg-cfg.local\n');
  run('config', '--file', path.join(xdgDir, 'git', 'config'), 'core.excludesfile', xdgExcludes.replace(/\\/g, '/'));
  writeFileSync(path.join(cwd, 'xdg-cfg.local'), 'a\n');

  // Positive control: disabled global config reports xdg-cfg.local as untracked.
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }))?.changedFiles, 1);
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);
});

void it('honors global [includeIf "gitdir:..."] core.excludesfile', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const includedConfig = path.join(home, '.gitconfig-work');
  const includedIgnore = path.join(home, '.gitignore-work');
  const repoPosix = `${realpathSync.native(cwd).replace(/\\/g, '/')}/`;
  writeFileSync(includedIgnore, 'work-only.local\n');
  run('config', '--file', includedConfig, 'core.excludesfile', includedIgnore.replace(/\\/g, '/'));
  writeFileSync(
    path.join(home, '.gitconfig'),
    `[includeIf "gitdir:${repoPosix}"]\n\tpath = ${includedConfig.replace(/\\/g, '/')}\n`,
  );
  writeFileSync(path.join(cwd, 'work-only.local'), 'line1\nline2\n');

  // Positive control: disabled global config reports work-only.local as untracked.
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }))?.changedFiles, 1);
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);
});

void it('honors GIT_CONFIG_SYSTEM core.excludesfile', (test) => {
  const { root, cwd, run, makeCtx } = createRepoFixture(test);
  const systemConfig = path.join(root, 'system-gitconfig');
  const systemIgnore = path.join(root, 'system-ignore');
  writeFileSync(systemIgnore, 'sys.local\n');
  run('config', '--file', systemConfig, 'core.excludesfile', systemIgnore.replace(/\\/g, '/'));
  writeFileSync(path.join(cwd, 'sys.local'), 'line1\n');

  // Positive control: GIT_CONFIG_NOSYSTEM=1 disables system excludes.
  assert.equal(
    collectGitState(cwd, makeCtx({ GIT_CONFIG_SYSTEM: systemConfig, GIT_CONFIG_NOSYSTEM: '1' }))?.changedFiles,
    1,
  );
  assert.equal(
    collectGitState(cwd, makeCtx({ GIT_CONFIG_SYSTEM: systemConfig, GIT_CONFIG_NOSYSTEM: undefined }))?.dirty,
    false,
  );
});

void it('honors repo-local core.excludesfile and empty core.excludesfile override', (test) => {
  const { root, cwd, xdgDir, run, makeCtx } = createRepoFixture(test);
  const localExcludes = path.join(root, 'local-ignore');
  writeFileSync(localExcludes, 'local-only.txt\n');
  writeFileSync(path.join(cwd, 'local-only.txt'), 'l1\nl2\n');

  // Positive control: without repo-local core.excludesfile, local-only.txt is untracked.
  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);

  run('config', '--local', 'core.excludesfile', localExcludes.replace(/\\/g, '/'));
  assert.equal(collectGitState(cwd, makeCtx())?.dirty, false);

  // Empty repo-local core.excludesfile disables XDG fallback ignore.
  mkdirSync(path.join(xdgDir, 'git'), { recursive: true });
  writeFileSync(path.join(xdgDir, 'git', 'ignore'), 'local-only.txt\n');
  run('config', '--local', 'core.excludesfile', '');
  assert.equal(collectGitState(cwd, makeCtx())?.changedFiles, 1);
});

void it('expands Git native %(prefix)/ core.excludesfile paths before validation', (test) => {
  const { root, cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalConfig = path.join(home, '.gitconfig');
  const tempIgnore = path.join(root, 'expanded-prefix-ignore');
  writeFileSync(tempIgnore, 'prefix-check.txt\n');
  writeFileSync(path.join(cwd, 'prefix-check.txt'), 'line1\n');

  // Positive control: without global excludesfile, prefix-check.txt is reported untracked.
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }))?.changedFiles, 1);

  const gitPrefix = execFileSync(
    'git',
    ['-c', 'core.excludesfile=%(prefix)/x', 'config', '--no-includes', '--type=path', '--get', 'core.excludesfile'],
    { cwd, encoding: 'utf8', timeout: GIT_FIXTURE_TIMEOUT_MS },
  )
    .trim()
    .replace(/[/\\]x$/, '');
  const relFromPrefix = path
    .relative(realpathSync.native(gitPrefix), realpathSync.native(tempIgnore))
    .replace(/\\/g, '/');
  if (!path.isAbsolute(relFromPrefix)) {
    run('config', '--file', globalConfig, 'core.excludesfile', `%(prefix)/${relFromPrefix}`);
    assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);
  }
});

void it('expands Git native ~user/ core.excludesfile paths without shadowing from worktree', (test) => {
  const userInfo = os.userInfo();
  if (process.platform === 'win32' || userInfo.username.length === 0 || userInfo.homedir.length === 0) return;
  const { root, cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalConfig = path.join(home, '.gitconfig');
  const tempIgnore = path.join(root, 'expanded-user-ignore');
  writeFileSync(tempIgnore, 'tilde-check.txt\n');
  writeFileSync(path.join(cwd, 'tilde-check.txt'), 'line1\n');

  // Positive control: without global excludesfile, tilde-check.txt is untracked.
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }))?.changedFiles, 1);

  const relFromUserHome = path.relative(userInfo.homedir, realpathSync.native(tempIgnore)).replace(/\\/g, '/');
  if (!path.isAbsolute(relFromUserHome)) {
    run('config', '--file', globalConfig, 'core.excludesfile', `~${userInfo.username}/${relFromUserHome}`);
    assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.dirty, false);
  }

  const fakeWorktreeTilde = path.join(cwd, `~${userInfo.username}`);
  mkdirSync(fakeWorktreeTilde, { recursive: true });
  writeFileSync(path.join(fakeWorktreeTilde, 'missing-from-real-home.ignore'), 'tilde-check.txt\n');
  mkdirSync(path.join(cwd, '.git', 'info'), { recursive: true });
  writeFileSync(path.join(cwd, '.git', 'info', 'exclude'), `~${userInfo.username}/\n`);
  run('config', '--file', globalConfig, 'core.excludesfile', `~${userInfo.username}/missing-from-real-home.ignore`);
  if (!existsSync(path.join(userInfo.homedir, 'missing-from-real-home.ignore'))) {
    assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }))?.changedFiles, 1);
  }
});

void it('fails closed when global core.excludesfile references a nonexistent ~user/', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalConfig = path.join(home, '.gitconfig');
  writeFileSync(path.join(cwd, 'prefix-check.txt'), 'line1\n');

  // Positive control: baseline repo collects cleanly before setting invalid ~user/.
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }))?.changedFiles, 1);

  run('config', '--file', globalConfig, 'core.excludesfile', '~codex_hud_nonexistent_user_99999/ignore');
  assert.equal(collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined })), null);
});

void it('isolates in-memory git cache across distinct git config env contexts at identical timestamps', async (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalIgnore = path.join(home, '.gitignore_global');
  const globalConfig = path.join(home, '.gitconfig');
  writeFileSync(globalIgnore, 'env-sensitive.local\n');
  run('config', '--file', globalConfig, 'core.excludesfile', globalIgnore.replace(/\\/g, '/'));
  writeFileSync(path.join(cwd, 'env-sensitive.local'), 'line1\n');

  const fixedNow = 1_780_000_000_000;
  const syncWithoutGlobal = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }, fixedNow));
  const syncWithGlobal = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }, fixedNow));
  assert.equal(syncWithoutGlobal?.changedFiles, 1);
  assert.equal(syncWithGlobal?.dirty, false);

  // Use a separate fresh repo fixture so async isolation exercises cold cache misses at identical timestamps.
  const asyncFixture = createRepoFixture(test);
  const asyncGlobalIgnore = path.join(asyncFixture.home, '.gitignore_global');
  const asyncGlobalConfig = path.join(asyncFixture.home, '.gitconfig');
  writeFileSync(asyncGlobalIgnore, 'env-sensitive.local\n');
  asyncFixture.run('config', '--file', asyncGlobalConfig, 'core.excludesfile', asyncGlobalIgnore.replace(/\\/g, '/'));
  writeFileSync(path.join(asyncFixture.cwd, 'env-sensitive.local'), 'line1\n');

  const asyncWithoutGlobal = await collectGitStateAsync(
    asyncFixture.cwd,
    asyncFixture.makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE }, fixedNow),
  );
  const asyncWithGlobal = await collectGitStateAsync(
    asyncFixture.cwd,
    asyncFixture.makeCtx({ GIT_CONFIG_GLOBAL: undefined }, fixedNow),
  );
  assert.equal(asyncWithoutGlobal?.changedFiles, 1);
  assert.equal(asyncWithGlobal?.dirty, false);
});

void it('ignores non-allowlisted global settings such as core.attributesFile during working-tree diff', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  const globalAttrs = path.join(home, '.gitattributes_global');
  const globalConfig = path.join(home, '.gitconfig');
  writeFileSync(globalAttrs, '*.txt -diff\n');
  run('config', '--file', globalConfig, 'core.attributesfile', globalAttrs.replace(/\\/g, '/'));
  writeFileSync(path.join(cwd, 'base.txt'), 'base\nnext\n');

  // Positive control: raw git diff with global core.attributesFile marks base.txt binary (no added lines).
  const rawNumstat = execFileSync('git', ['diff', '--numstat', 'HEAD', '--'], {
    cwd,
    env: { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
    timeout: GIT_FIXTURE_TIMEOUT_MS,
  }).trim();
  assert.match(rawNumstat, /^-\t-\tbase\.txt$/);

  const state = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  assert.equal(state?.changedFiles, 1);
  assert.equal(state?.diffAdded, 1);
});

void it('succeeds when config probe exits with code 1 and fails closed on broken config', async (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);
  writeFileSync(path.join(cwd, '.git', 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');

  const syncClean = collectGitState(cwd, makeCtx());
  const asyncClean = await collectGitStateAsync(cwd, makeCtx());
  assert.equal(syncClean?.branch, 'main');
  assert.equal(syncClean?.dirty, false);
  assert.deepEqual(asyncClean, syncClean);

  writeFileSync(path.join(cwd, '.git', 'config'), '[core\n\tbroken\n');
  assert.equal(collectGitState(cwd, makeCtx()), null);
  assert.equal(await collectGitStateAsync(cwd, makeCtx()), null);
});

void it('never runs global or private-tmpdir includeIf filter commands with required=true', async (test) => {
  const { root, cwd, home, isoTmp, run, makeCtx } = createRepoFixture(test);
  const globalConfig = path.join(home, '.gitconfig');
  const tmpdirInclude = path.join(home, '.gitconfig-tmp');
  const liveMarker = path.join(root, 'live-filter-ran');
  const blockedMarker = path.join(root, 'blocked-filter-ran');
  const tmpdirMarker = path.join(root, 'tmpdir-filter-ran');

  writeFileSync(path.join(cwd, '.gitattributes'), '*.txt filter=reqfilt\n*.md filter=tmpfilt\n');
  writeFileSync(path.join(cwd, 'note.md'), 'md1\n');
  run('add', '--', '.gitattributes', 'note.md');
  const base = run(
    '-c',
    'user.name=Git Fixture',
    '-c',
    'user.email=git@example.invalid',
    'commit-tree',
    run('write-tree'),
    '-m',
    'Add gitattributes',
  );
  run('update-ref', 'HEAD', base);
  writeFileSync(path.join(cwd, 'base.txt'), 'base\nnext\n');
  writeFileSync(path.join(cwd, 'note.md'), 'md1\nmd2\n');

  // Positive control: prove the global filter actually executes under un-isolated git.
  const liveConfig = path.join(root, 'live-gitconfig');
  run(
    'config',
    '--file',
    liveConfig,
    'filter.reqfilt.clean',
    `sh -c "touch '${liveMarker.replace(/\\/g, '/')}' && cat"`,
  );
  execFileSync('git', ['diff', '--numstat', 'HEAD', '--'], {
    cwd,
    env: { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: liveConfig, GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
    timeout: GIT_FIXTURE_TIMEOUT_MS,
  });
  assert.equal(existsSync(liveMarker), true);

  const isoTmpPosix = `${realpathSync.native(isoTmp).replace(/\\/g, '/')}/`;
  run(
    'config',
    '--file',
    tmpdirInclude,
    'filter.tmpfilt.clean',
    `sh -c "touch '${tmpdirMarker.replace(/\\/g, '/')}' && cat"`,
  );
  run('config', '--file', tmpdirInclude, 'filter.tmpfilt.required', 'true');
  writeFileSync(
    globalConfig,
    [
      '[filter "reqfilt"]',
      `\tclean = sh -c "touch '${blockedMarker.replace(/\\/g, '/')}' && cat"`,
      '\trequired = true',
      `[includeIf "gitdir:${isoTmpPosix}"]`,
      `\tpath = ${tmpdirInclude.replace(/\\/g, '/')}`,
      '',
    ].join('\n'),
  );

  const syncState = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  const asyncState = await collectGitStateAsync(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  assert.equal(syncState?.changedFiles, 2);
  assert.equal(syncState?.diffAdded, 2);
  assert.deepEqual(asyncState, syncState);
  assert.equal(existsSync(blockedMarker), false);
  assert.equal(existsSync(tmpdirMarker), false);
});

void it('ignores global color.diff=always when counting tracked diff lines', (test) => {
  const { cwd, home, run, makeCtx } = createRepoFixture(test);
  run('config', '--file', path.join(home, '.gitconfig'), 'color.diff', 'always');
  writeFileSync(path.join(cwd, 'base.txt'), 'base\nnext\n');

  const state = collectGitState(cwd, makeCtx({ GIT_CONFIG_GLOBAL: undefined }));
  assert.equal(state?.changedFiles, 1);
  assert.equal(state?.diffAdded, 1);
});
