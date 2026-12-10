import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

export const GIT_FIXTURE_TIMEOUT_MS: number = 5_000;
export const NULL_DEVICE: string = process.platform === 'win32' ? 'NUL' : '/dev/null';

export interface ConfigFixture {
  readonly root: string;
  readonly cwd: string;
  readonly home: string;
  readonly xdgDir: string;
  readonly isoTmp: string;
  readonly run: (...args: string[]) => string;
  readonly makeCtx: (
    envOverrides?: Readonly<Record<string, string | undefined>>,
    fixedNowMs?: number,
  ) => {
    readonly env: Record<string, string | undefined>;
    readonly homedir: string;
    readonly platform: NodeJS.Platform;
    readonly nowMs: () => number;
    readonly tmpdir: string;
    readonly gitTimeoutMs: number;
  };
}

export function createRepoFixture(test: TestContext): ConfigFixture {
  const root = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-gitcfg-'));
  test.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'repo');
  const home = path.join(root, 'home');
  const xdgDir = path.join(root, 'xdg');
  const isoTmp = path.join(root, 'iso-tmp');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(xdgDir, { recursive: true });
  mkdirSync(isoTmp, { recursive: true });

  const setupEnv: Record<string, string | undefined> = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: xdgDir,
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const run = (...args: string[]): string =>
    execFileSync('git', args, { cwd, env: setupEnv, encoding: 'utf8', timeout: GIT_FIXTURE_TIMEOUT_MS }).trim();

  run('init', '--quiet', '--initial-branch=main', '--template=');
  writeFileSync(path.join(cwd, 'base.txt'), 'base\n');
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

  let step = 0;
  const makeCtx = (envOverrides: Readonly<Record<string, string | undefined>> = {}, fixedNowMs?: number) => {
    step += 1;
    const timestamp = fixedNowMs ?? Date.now() + step * 10_000;
    return {
      env: { ...setupEnv, ...envOverrides },
      homedir: home,
      platform: process.platform,
      nowMs: () => timestamp,
      tmpdir: isoTmp,
      gitTimeoutMs: GIT_FIXTURE_TIMEOUT_MS,
    };
  };

  return { root, cwd, home, xdgDir, isoTmp, run, makeCtx };
}
