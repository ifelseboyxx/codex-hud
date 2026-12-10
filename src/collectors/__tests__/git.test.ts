import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';

import { countBufferLines, countUntrackedLines, unquoteGitPath } from '../git-untracked.ts';
import { collectGitState, collectGitStateAsync } from '../git.ts';

const GIT_FIXTURE_TIMEOUT_MS = 5_000;
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';

function createGitFixture(test: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-git-'));
  test.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'repo');
  const home = path.join(root, 'home');
  const xdg = path.join(root, 'xdg');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: xdg,
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const run = (...args: string[]): string =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', timeout: GIT_FIXTURE_TIMEOUT_MS }).trim();
  run('init', '--quiet', '--initial-branch=main', '--template=');
  const ctx = {
    env,
    homedir: home,
    platform: process.platform,
    nowMs: Date.now,
    tmpdir: os.tmpdir(),
    gitTimeoutMs: GIT_FIXTURE_TIMEOUT_MS,
  };
  return { cwd, ctx, run };
}

void it('counts net tracked text changes from HEAD in sync and async collection', async (test) => {
  const { cwd, ctx, run } = createGitFixture(test);
  const textPath = path.join(cwd, 'tracked.txt');
  const binaryPath = path.join(cwd, 'tracked.bin');
  writeFileSync(textPath, 'keep\nremove\n');
  writeFileSync(binaryPath, Buffer.from([0, 1]));
  run('add', '--', 'tracked.txt', 'tracked.bin');
  const base = run(
    '-c',
    'user.name=Git Fixture',
    '-c',
    'user.email=git@example.invalid',
    'commit-tree',
    run('write-tree'),
    '-m',
    'Baseline',
  );
  run('update-ref', 'HEAD', base);
  run('config', '--local', 'diff.relative', 'true');

  writeFileSync(textPath, 'keep\nstaged\n');
  run('add', '--', 'tracked.txt');
  writeFileSync(textPath, 'keep\nstaged\nunstaged\n');
  writeFileSync(binaryPath, Buffer.from([0, 2, 3]));
  writeFileSync(path.join(cwd, 'HEAD'), 'untracked\n');
  const subdir = path.join(cwd, 'nested');
  mkdirSync(subdir);

  const sync = collectGitState(cwd, ctx);
  const async = await collectGitStateAsync(subdir, ctx);
  assert.equal(sync?.changedFiles, 3);
  assert.equal(sync.diffAdded, 3);
  assert.equal(sync.diffDeleted, 1);
  assert.equal(sync.untracked, 1);
  assert.deepEqual(async, sync);
});

void it('counts untracked text lines across nested directories while skipping binary, oversized, and symlink files', async (test) => {
  const { cwd, ctx, run } = createGitFixture(test);
  writeFileSync(path.join(cwd, 'base.txt'), 'init\n');
  run('add', '--', 'base.txt');
  const base = run(
    '-c',
    'user.name=Git Fixture',
    '-c',
    'user.email=git@example.invalid',
    'commit-tree',
    run('write-tree'),
    '-m',
    'Baseline',
  );
  run('update-ref', 'HEAD', base);

  const nested = path.join(cwd, 'newdir');
  mkdirSync(nested);
  writeFileSync(path.join(nested, 'a.ts'), 'one\ntwo\nthree\n');
  writeFileSync(path.join(nested, '..env'), 'KEY=1\n');
  writeFileSync(path.join(nested, 'b.ts'), 'four');
  writeFileSync(path.join(nested, 'bin.dat'), Buffer.from([1, 0, 2, 10]));
  writeFileSync(path.join(nested, 'huge.txt'), 'x\n'.repeat(200_000));
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-outside-'));
  test.after(() => rmSync(outsideDir, { recursive: true, force: true }));
  const outside = path.join(outsideDir, 'secret.txt');
  writeFileSync(outside, 'secret1\nsecret2\n');
  if (process.platform !== 'win32') {
    symlinkSync(outside, path.join(nested, 'link.txt'));
    symlinkSync(outsideDir, path.join(nested, 'dirlink'));
  }

  // Positive control: baseline valid untracked files are counted cleanly before testing escapes.
  assert.equal(countUntrackedLines(cwd, ['newdir/a.ts', 'newdir/..env'], process.platform), 4);
  const relOutside = path.relative(cwd, outside);
  assert.equal(
    countUntrackedLines(
      cwd,
      ['newdir/a.ts', 'newdir/..env', 'newdir/link.txt', 'newdir/dirlink/secret.txt', relOutside],
      process.platform,
    ),
    4,
  );

  const state = await collectGitStateAsync(nested, ctx);
  assert.equal(state?.dirty, true);
  assert.equal(state?.changedFiles, process.platform === 'win32' ? 5 : 7);
  assert.equal(state?.diffAdded, 5);
  assert.equal(state?.diffDeleted, 0);
  assert.equal(unquoteGitPath('"\\344\\270\\255\\346\\226\\207.txt"'), '中文.txt');
  const nonBmp = String.fromCodePoint(0x20000);
  assert.equal(unquoteGitPath(`"tab\\t${nonBmp}.txt"`), `tab\t${nonBmp}.txt`);
  assert.equal(countBufferLines(Buffer.from('a\nb')), 2);
  assert.equal(countBufferLines(Buffer.from([0x61, 0x00, 0x0a])), 0);
});

void it('counts staged additions and later edits on a branch before its first commit', async (test) => {
  const { cwd, ctx, run } = createGitFixture(test);
  const textPath = path.join(cwd, 'tracked.txt');
  writeFileSync(textPath, 'one\n');
  run('add', '--', 'tracked.txt');
  writeFileSync(textPath, 'two\nthree\n');

  const state = await collectGitStateAsync(cwd, ctx);
  assert.equal(state?.diffAdded, 2);
  assert.equal(state.diffDeleted, 0);
});

void it('collects working-tree changes independently of repository clean filters', async (test) => {
  const { cwd, ctx, run } = createGitFixture(test);
  const textPath = path.join(cwd, 'tracked.txt');
  writeFileSync(path.join(cwd, '.gitattributes'), 'tracked.txt filter=strip-comments\n');
  writeFileSync(textPath, 'keep\n# before\n');
  run('add', '--', '.gitattributes', 'tracked.txt');
  const base = run(
    '-c',
    'user.name=Git Fixture',
    '-c',
    'user.email=git@example.invalid',
    'commit-tree',
    run('write-tree'),
    '-m',
    'Baseline',
  );
  run('update-ref', 'HEAD', base);
  assert.equal(run('status', '--porcelain=v2'), '');
  run('config', '--local', 'filter.strip-comments.clean', 'git stripspace --strip-comments');
  utimesSync(textPath, 1, 1);
  assert.match(run('status', '--porcelain=v2'), /^1 \.M /);
  assert.equal((await collectGitStateAsync(cwd, ctx))?.dirty, false);

  writeFileSync(textPath, 'keep\n# after\n# added\n');
  assert.equal(run('diff', '--numstat', 'HEAD', '--'), '0\t1\ttracked.txt');
  const subdir = path.join(cwd, 'nested');
  mkdirSync(subdir);
  const state = await collectGitStateAsync(subdir, ctx);
  assert.equal(state?.diffAdded, 2);
  assert.equal(state.diffDeleted, 1);
});
