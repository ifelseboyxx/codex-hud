import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';

import { nonEmptyStr } from '../domain/guards.ts';
import type { RawGitState } from '../domain/session-state.ts';
import { sanitizeTerminalLabel } from '../domain/text.ts';
import { lstatIfPresentSync } from '../platform/atomic-fs.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { realpathExistingPrefixSync } from '../platform/safe-path.ts';

const GIT_TIMEOUT_MS = 150;
const GIT_CACHE_TTL_MS = 2000;
const GIT_MAX_BUFFER_BYTES = 256 * 1024;

interface CachedGitEntry {
  readonly state: RawGitState | null;
  readonly fetchedAtMs: number;
  readonly headMtimeMs: number | null;
  readonly indexMtimeMs: number | null;
}

const gitMemoryCache = new Map<string, CachedGitEntry>();

export function parseGitPorcelainV2(stdout: string): RawGitState | null {
  if (stdout.length === 0) return null;
  let branch: string | null = null;
  let oid: string | null = null;
  let detached = false;
  let ahead = 0;
  let behind = 0;
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  let deleted = 0;
  let renamed = 0;
  let conflicted = 0;
  let stash = 0;

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.startsWith('# branch.oid ')) {
      oid = rawLine.slice('# branch.oid '.length).trim();
    } else if (rawLine.startsWith('# branch.head ')) {
      const val = rawLine.slice('# branch.head '.length).trim();
      if (val === '(detached)') {
        detached = true;
      } else {
        branch = sanitizeTerminalLabel(val);
      }
    } else if (rawLine.startsWith('# branch.ab ')) {
      const match = /\+(\d+)\s+-(\d+)/.exec(rawLine);
      if (match?.[1] && match[2]) {
        ahead = Number.parseInt(match[1], 10);
        behind = Number.parseInt(match[2], 10);
      }
    } else if (rawLine.startsWith('# stash ')) {
      const count = Number.parseInt(rawLine.slice('# stash '.length).trim(), 10);
      if (Number.isFinite(count) && count > 0) stash = count;
    } else if (rawLine.startsWith('u ')) {
      conflicted += 1;
    } else if (rawLine.startsWith('1 ') || rawLine.startsWith('2 ')) {
      const xy = rawLine.slice(2, 4);
      const x = xy[0] ?? '.';
      const y = xy[1] ?? '.';
      if (x === 'R' || x === 'C') {
        staged += 1;
        renamed += 1;
      } else if (x === 'D') {
        staged += 1;
        deleted += 1;
      } else if (x !== '.' && x !== '?') {
        staged += 1;
      }
      if (y === 'D') {
        unstaged += 1;
        deleted += 1;
      } else if (y !== '.' && y !== '?') {
        unstaged += 1;
      }
    } else if (rawLine.startsWith('? ')) {
      untracked += 1;
    }
  }

  if (detached && branch === null && oid !== null && oid !== '(initial)') {
    branch = oid.slice(0, 7);
  }
  if (branch === null || branch.length === 0) return null;
  const dirty = staged > 0 || unstaged > 0 || deleted > 0 || renamed > 0 || untracked > 0 || conflicted > 0;
  return { branch, detached, dirty, staged, unstaged, untracked, deleted, renamed, conflicted, stash, ahead, behind };
}

function nullDeviceForPlatform(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

function buildIsolatedGitEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const nullDev = nullDeviceForPlatform(platform);
  const isolated: Record<string, string> = {
    LANG: 'C',
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_GLOBAL: nullDev,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
  };
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'COMSPEC'] as const) {
    const val = nonEmptyStr(env[key]);
    if (val !== undefined) isolated[key] = val;
  }
  return isolated;
}

function buildGitStatusArgs(platform: NodeJS.Platform): string[] {
  return [
    '--no-optional-locks',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-c',
    `core.hooksPath=${nullDeviceForPlatform(platform)}`,
    'status',
    '--porcelain=v2',
    '--branch',
    '--show-stash',
  ];
}

function probeGitMetaMtimes(cwd: string): { readonly head: number | null; readonly index: number | null } {
  const gitEntry = lstatIfPresentSync(path.join(cwd, '.git'));
  if (gitEntry === null || !gitEntry.isDirectory()) return { head: null, index: null };
  const head = lstatIfPresentSync(path.join(cwd, '.git', 'HEAD'));
  const index = lstatIfPresentSync(path.join(cwd, '.git', 'index'));
  return { head: head?.mtimeMs ?? null, index: index?.mtimeMs ?? null };
}

function writeGitCacheEntry(
  canonicalCwd: string,
  state: RawGitState | null,
  fetchedAtMs: number,
  meta: { readonly head: number | null; readonly index: number | null },
): void {
  if (gitMemoryCache.has(canonicalCwd)) {
    gitMemoryCache.delete(canonicalCwd);
  } else if (gitMemoryCache.size >= 64) {
    const oldest = gitMemoryCache.keys().next().value;
    if (oldest !== undefined) gitMemoryCache.delete(oldest);
  }
  gitMemoryCache.set(canonicalCwd, {
    state,
    fetchedAtMs,
    headMtimeMs: meta.head,
    indexMtimeMs: meta.index,
  });
}

export function collectGitState(
  cwd: string | null,
  ctx: Pick<RuntimeContext, 'env' | 'nowMs' | 'platform'>,
): RawGitState | null {
  if (cwd === null || cwd.trim().length === 0) return null;
  const canonicalCwd = realpathExistingPrefixSync(cwd);
  const nowMs = ctx.nowMs();
  const meta = probeGitMetaMtimes(canonicalCwd);
  const cached = gitMemoryCache.get(canonicalCwd);
  if (
    cached !== undefined &&
    nowMs - cached.fetchedAtMs < GIT_CACHE_TTL_MS &&
    cached.headMtimeMs === meta.head &&
    cached.indexMtimeMs === meta.index
  ) {
    return cached.state;
  }

  let state: RawGitState | null = null;
  try {
    const out = execFileSync('git', buildGitStatusArgs(ctx.platform), {
      cwd: canonicalCwd,
      env: buildIsolatedGitEnv(ctx.env, ctx.platform),
      encoding: 'utf8',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    state = parseGitPorcelainV2(out);
  } catch {
    state = null;
  }

  writeGitCacheEntry(canonicalCwd, state, nowMs, meta);
  return state;
}

export function collectGitStateAsync(
  cwd: string | null,
  ctx: Pick<RuntimeContext, 'env' | 'nowMs' | 'platform'>,
): Promise<RawGitState | null> {
  if (cwd === null || cwd.trim().length === 0) return Promise.resolve(null);
  const canonicalCwd = realpathExistingPrefixSync(cwd);
  const nowMs = ctx.nowMs();
  const meta = probeGitMetaMtimes(canonicalCwd);
  const cached = gitMemoryCache.get(canonicalCwd);
  if (
    cached !== undefined &&
    nowMs - cached.fetchedAtMs < GIT_CACHE_TTL_MS &&
    cached.headMtimeMs === meta.head &&
    cached.indexMtimeMs === meta.index
  ) {
    return Promise.resolve(cached.state);
  }

  return new Promise((resolve) => {
    execFile(
      'git',
      buildGitStatusArgs(ctx.platform),
      {
        cwd: canonicalCwd,
        env: buildIsolatedGitEnv(ctx.env, ctx.platform),
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (err, stdout) => {
        const state = err === null ? parseGitPorcelainV2(stdout) : null;
        writeGitCacheEntry(canonicalCwd, state, ctx.nowMs(), meta);
        resolve(state);
      },
    );
  });
}

export function resolveGitRepoRoot(cwd: string, ctx: Pick<RuntimeContext, 'env' | 'platform'>): string | null {
  try {
    const out = execFileSync(
      'git',
      [
        '--no-optional-locks',
        '-c',
        `core.hooksPath=${nullDeviceForPlatform(ctx.platform)}`,
        'rev-parse',
        '--show-toplevel',
      ],
      {
        cwd,
        env: buildIsolatedGitEnv(ctx.env, ctx.platform),
        encoding: 'utf8',
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    return out.length > 0 ? realpathExistingPrefixSync(out) : null;
  } catch {
    return null;
  }
}
