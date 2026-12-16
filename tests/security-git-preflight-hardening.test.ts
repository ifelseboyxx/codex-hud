import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

import { validateDiscoveredRepositoryPaths } from '../src/collectors/git-env.ts';
import { collectGitState, collectGitStateAsync, resolveGitRepoRoot } from '../src/collectors/git.ts';
import { extractGitConfigDirectives } from '../src/domain/git-config-parser.ts';
import { preflightGitConfig, preflightGitConfigAsync } from '../src/platform/git-config-preflight.ts';
import { realpathExistingPrefixSync, realpathStrictSync, resolveStepByStepPath } from '../src/platform/safe-path.ts';
import { createRepoFixture, GIT_FIXTURE_TIMEOUT_MS, NULL_DEVICE } from './lib/git-config-fixture.ts';

void it('resolves relative includes from symlinked host configs against open-path dir, not realpath dir', async (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const realDir = path.join(root, 'real');
  const linkDir = path.join(root, 'linkdir');
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(realDir, { recursive: true });
  mkdirSync(linkDir, { recursive: true });

  const codexFile = path.join(codexHome, 'config.toml');
  writeFileSync(codexFile, '[user]\n\tname = codex\n');
  writeFileSync(path.join(realDir, 'base.cfg'), '[include]\n\tpath = child.cfg\n');
  writeFileSync(path.join(realDir, 'child.cfg'), '[core]\n\tautocrlf = false\n');
  writeFileSync(path.join(linkDir, 'child.cfg'), '[core]\n\tautocrlf = false\n');
  const aliasCfg = path.join(linkDir, 'alias.cfg');
  symlinkSync(path.join(realDir, 'base.cfg'), aliasCfg);

  // Positive control: safe sibling under symlink open-path directory collects cleanly.
  const okCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: aliasCfg });
  assert.equal(collectGitState(cwd, okCtx)?.branch, 'main');
  assert.equal(
    (await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: aliasCfg })))?.branch,
    'main',
  );
  assert.equal(resolveGitRepoRoot(cwd, okCtx), realpathSync.native(cwd));

  // Attack: symlink open-path sibling targets Codex Home while realpath sibling stays harmless.
  rmSync(path.join(linkDir, 'child.cfg'));
  symlinkSync(codexFile, path.join(linkDir, 'child.cfg'));
  const blockedCtx = makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: aliasCfg });
  assert.equal(collectGitState(cwd, blockedCtx), null);
  assert.equal(await collectGitStateAsync(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: aliasCfg })), null);
  assert.equal(resolveGitRepoRoot(cwd, blockedCtx), null);
});

void it('blocks intermediate symlink hops traversing Codex Home and verifies each hop identity', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, home, makeCtx } = createRepoFixture(test);
  const codexHome = path.join(home, '.codex');
  const outsideA = path.join(root, 'outside-a');
  const outsideB = path.join(root, 'outside-b');
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(outsideA, { recursive: true });
  mkdirSync(outsideB, { recursive: true });

  const finalCfg = path.join(outsideB, 'final.cfg');
  writeFileSync(finalCfg, '[core]\n\tautocrlf = false\n');
  const midSafeA = path.join(outsideA, 'mid-a');
  const midSafeB = path.join(outsideA, 'mid-b');
  const midCodex = path.join(codexHome, 'mid-codex');
  symlinkSync(finalCfg, midSafeA);
  symlinkSync(finalCfg, midSafeB);
  symlinkSync(finalCfg, midCodex);

  const entryLink = path.join(root, 'entry.cfg');
  symlinkSync(midSafeA, entryLink);

  // Positive control: 2-hop symlink chain entirely outside Codex Home passes preflight and verifies identities.
  const preOk = preflightGitConfig(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: entryLink }));
  assert.equal(preOk.status, 'ok');
  assert.equal(preOk.verifyIdentities(), true);

  // Swapping intermediate hop target to another link with the SAME final file must fail identity verification.
  rmSync(entryLink);
  symlinkSync(midSafeB, entryLink);
  assert.equal(preOk.verifyIdentities(), false);

  // Intermediate hop traversing Codex Home before exiting to an outside file must be rejected.
  rmSync(entryLink);
  symlinkSync(midCodex, entryLink);
  const walked = resolveStepByStepPath(root, entryLink, { codexHome, platform: process.platform });
  assert.equal(walked.status, 'invalid');
  assert.equal(collectGitState(cwd, makeCtx({ CODEX_HOME: codexHome, GIT_CONFIG_GLOBAL: entryLink })), null);
});

void it('parses valid Git line continuations in include.path and core.worktree without breaking spoof defense', (test) => {
  const parsed = extractGitConfigDirectives(
    '[core]\n\tworktree = ..\\\n/workspace\n[include]\n\tpath = "sub\\\r\n/child.cfg"\n',
  );
  assert.deepEqual(parsed, {
    includeTargets: ['sub/child.cfg'],
    worktreeValues: ['../workspace'],
    hasSafeDirectory: false,
  });

  const { cwd, home, makeCtx } = createRepoFixture(test);
  writeFileSync(path.join(home, 'part.gitconfig'), '[core]\n\tautocrlf = false\n');
  writeFileSync(
    path.join(home, '.gitconfig'),
    `[include]\n\tpath = "${home.replace(/\\/g, '/')}\\\n/part.gitconfig"\n`,
  );
  const ctx = makeCtx({ GIT_CONFIG_GLOBAL: undefined });
  assert.equal(collectGitState(cwd, ctx)?.branch, 'main');
  assert.equal(resolveGitRepoRoot(cwd, ctx), realpathSync.native(cwd));
});

void it('skips non-executable git decoys on PATH and binds deterministic system config env', (test) => {
  if (process.platform === 'win32') return;
  const { root, cwd, makeCtx } = createRepoFixture(test);
  const decoyBinDir = path.join(root, 'decoy', 'bin');
  const decoyEtcDir = path.join(root, 'decoy', 'etc');
  mkdirSync(decoyBinDir, { recursive: true });
  mkdirSync(decoyEtcDir, { recursive: true });
  const decoyGit = path.join(decoyBinDir, 'git');
  writeFileSync(decoyGit, '#!/bin/sh\nexit 1\n');
  chmodSync(decoyGit, 0o644);

  const realPath = process.env.PATH ?? '/usr/bin:/bin';
  const ctx = makeCtx({
    PATH: `${decoyBinDir}:${realPath}`,
    GIT_CONFIG_NOSYSTEM: undefined,
    GIT_CONFIG_SYSTEM: undefined,
  });
  const pre = preflightGitConfig(cwd, ctx);
  assert.equal(pre.status, 'ok');
  assert.notEqual(pre.gitBinary, decoyGit);
  assert.equal(collectGitState(cwd, ctx)?.branch, 'main');
});

void it('validates linked worktree identity and rejects gitDir/commonDir mismatch or newly created .git', (test) => {
  const { root, cwd, home, run, makeCtx } = createRepoFixture(test);
  const linked = path.join(root, 'linked-wt');
  run('worktree', 'add', '-q', '-b', 'wt-branch', linked);
  const subDir = path.join(linked, 'nested');
  mkdirSync(subDir, { recursive: true });

  // Positive control: linked worktree nested subdir collects cleanly and passes preflight.
  const ctx = makeCtx({ GIT_CONFIG_GLOBAL: NULL_DEVICE });
  const pre = preflightGitConfig(subDir, ctx);
  assert.equal(pre.status, 'ok');
  assert.equal(pre.verifyIdentities(), true);
  assert.equal(collectGitState(subDir, ctx)?.branch, 'wt-branch');
  assert.equal(resolveGitRepoRoot(subDir, ctx), realpathSync.native(linked));

  // Creating a missing .git inside nested subdir after preflight invalidates recorded missingPaths.
  writeFileSync(path.join(subDir, '.git'), 'gitdir: /nonexistent\n');
  assert.equal(pre.verifyIdentities(), false);

  // validateDiscoveredRepositoryPaths rejects mismatched gitDir/commonDir even when worktree matches.
  const codexHome = path.join(home, '.codex');
  const validDiscovered = {
    worktree: pre.locatedWorktree,
    gitDir: pre.locatedGitDir,
    commonDir: pre.locatedCommonDir,
    index: path.join(pre.locatedGitDir, 'index'),
    objects: path.join(pre.locatedCommonDir, 'objects'),
    excludes: path.join(pre.locatedCommonDir, 'info', 'exclude'),
    format: 'sha1' as const,
  };
  assert.notEqual(
    validateDiscoveredRepositoryPaths(
      validDiscovered,
      realpathSync.native(subDir),
      { worktree: pre.locatedWorktree, gitDir: pre.locatedGitDir, commonDir: pre.locatedCommonDir },
      codexHome,
      process.platform,
    ),
    null,
  );
  assert.equal(
    validateDiscoveredRepositoryPaths(
      { ...validDiscovered, gitDir: realpathSync.native(path.join(cwd, '.git')) },
      realpathSync.native(subDir),
      { worktree: pre.locatedWorktree, gitDir: pre.locatedGitDir, commonDir: pre.locatedCommonDir },
      codexHome,
      process.platform,
    ),
    null,
  );
});

void it('cancels async preflight cleanly when AbortSignal fires mid-traversal', async (test) => {
  const { cwd, makeCtx } = createRepoFixture(test);
  const lines = ['[core]', '\trepositoryformatversion = 0', '\tbare = false', '[include]'];
  for (let i = 0; i < 8; i += 1) {
    const fileName = `chunk-${String(i)}.gitconfig`;
    writeFileSync(path.join(cwd, fileName), '[core]\n\tautocrlf = false\n');
    lines.push(`\tpath = ../${fileName}`);
  }
  writeFileSync(path.join(cwd, '.git', 'config'), `${lines.join('\n')}\n`);

  // Positive control: active signal completes async preflight cleanly.
  const okController = new AbortController();
  const okRes = await preflightGitConfigAsync(cwd, makeCtx(), { signal: okController.signal });
  assert.equal(okRes.status, 'ok');

  // Abort fired on the event loop cancels async preflight before completion.
  const abortController = new AbortController();
  setImmediate(() => {
    abortController.abort();
  });
  const abortedRes = await preflightGitConfigAsync(cwd, makeCtx(), { signal: abortController.signal });
  assert.equal(abortedRes.status, 'unsafe');
  assert.equal(
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd,
      encoding: 'utf8',
      timeout: GIT_FIXTURE_TIMEOUT_MS,
    }).trim(),
    'true',
  );
});

void it('canonicalizes non-symlink path aliases without breaking git collection or forbidSymlinkRoots', async (test) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-alias-'));
  test.after(() => rmSync(root, { recursive: true, force: true }));
  const realDir = path.join(root, 'RunnerAdmin', 'Repo');
  const aliasDir = path.join(root, 'runneradmin', 'repo');
  const home = path.join(root, 'home');
  const codexHome = path.join(home, '.codex');
  const isoTmp = path.join(root, 'iso-tmp');
  mkdirSync(realDir, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(isoTmp, { recursive: true });

  let isNonSymlinkAlias = false;
  try {
    const realSt = lstatSync(realDir, { bigint: true });
    const aliasSt = lstatSync(aliasDir, { bigint: true });
    isNonSymlinkAlias = !aliasSt.isSymbolicLink() && realSt.dev === aliasSt.dev && realSt.ino === aliasSt.ino;
  } catch {
    isNonSymlinkAlias = false;
  }
  if (!isNonSymlinkAlias) return;

  const gitEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CODEX_HOME: codexHome,
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const runGit = (...args: string[]): string =>
    execFileSync('git', args, { cwd: realDir, env: gitEnv, encoding: 'utf8', timeout: GIT_FIXTURE_TIMEOUT_MS }).trim();
  runGit('init', '--quiet', '--initial-branch=main', '--template=');
  writeFileSync(path.join(realDir, 'base.txt'), 'base\n');
  runGit('add', '--', 'base.txt');
  const baseCommit = runGit(
    '-c',
    'user.name=Git Fixture',
    '-c',
    'user.email=git@example.invalid',
    'commit-tree',
    runGit('write-tree'),
    '-m',
    'Baseline',
  );
  runGit('update-ref', 'HEAD', baseCommit);

  const expectedCanonical = realpathSync.native(realDir);
  assert.equal(realpathStrictSync(aliasDir), expectedCanonical);
  assert.equal(
    realpathExistingPrefixSync(path.join(aliasDir, 'future', 'leaf.txt')),
    path.join(expectedCanonical, 'future', 'leaf.txt'),
  );

  const walkedBase = resolveStepByStepPath(aliasDir, 'base.txt', { codexHome, platform: process.platform });
  assert.equal(walkedBase.status, 'exists');
  assert.equal(walkedBase.realPath, path.join(expectedCanonical, 'base.txt'));

  const ctx = {
    env: gitEnv,
    homedir: home,
    platform: process.platform,
    nowMs: () => 1_780_000_000_000,
    tmpdir: isoTmp,
    gitTimeoutMs: GIT_FIXTURE_TIMEOUT_MS,
  };
  assert.equal(resolveGitRepoRoot(aliasDir, ctx), expectedCanonical);
  assert.equal(collectGitState(aliasDir, ctx)?.branch, 'main');
  assert.equal((await collectGitStateAsync(aliasDir, { ...ctx, nowMs: () => 1_780_000_010_000 }))?.branch, 'main');

  if (process.platform !== 'win32') {
    const outsideFile = path.join(root, 'outside.cfg');
    writeFileSync(outsideFile, '[core]\n\tautocrlf = false\n');
    symlinkSync(outsideFile, path.join(realDir, 'link.cfg'));

    // Positive control: symlink resolves when forbidSymlinkRoots is not set.
    const allowedWalk = resolveStepByStepPath(aliasDir, 'link.cfg', { codexHome, platform: process.platform });
    assert.equal(allowedWalk.status, 'exists');
    assert.equal(allowedWalk.realPath, realpathSync.native(outsideFile));

    // Accessing the symlink via a non-symlink alias path must still trigger forbidSymlinkRoots.
    const blockedWalk = resolveStepByStepPath(aliasDir, 'link.cfg', {
      codexHome,
      platform: process.platform,
      forbidSymlinkRoots: [realDir],
    });
    assert.equal(blockedWalk.status, 'invalid');
  }
});
