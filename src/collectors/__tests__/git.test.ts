import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';

import { collectGitState, collectGitStateAsync } from '../git.ts';

const GIT_FIXTURE_TIMEOUT_MS = 1_000;

function createGitFixture(test: TestContext) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-git-'));
  test.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, GIT_CONFIG_NOSYSTEM: '1' };
  const run = (...args: string[]): string =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', timeout: GIT_FIXTURE_TIMEOUT_MS }).trim();
  run('init', '--quiet', '--initial-branch=main', '--template=');
  const ctx = { env, homedir: cwd, platform: process.platform, nowMs: Date.now, tmpdir: os.tmpdir() };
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
  assert.equal(sync?.diffAdded, 2);
  assert.equal(sync.diffDeleted, 1);
  assert.equal(sync.untracked, 1);
  assert.deepEqual(async, sync);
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
