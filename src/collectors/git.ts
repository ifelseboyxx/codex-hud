import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

import { nonEmptyStr } from '../domain/guards.ts';
import type { RawGitState } from '../domain/session-state.ts';
import { hasC0C1ControlChars, sanitizeTerminalLabel } from '../domain/text.ts';
import { lstatIfPresentSync } from '../platform/atomic-fs.ts';
import { type GitObjectFormat, createGitIsolation } from '../platform/git-isolation.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { realpathExistingPrefixSync } from '../platform/safe-path.ts';
import { countUntrackedLines, extractUntrackedPaths } from './git-untracked.ts';

const GIT_TIMEOUT_MS = 150;
const GIT_CACHE_TTL_MS = 2000;
const GIT_MAX_BUFFER_BYTES = 256 * 1024;
const GIT_REPO_ARGS = [
  'rev-parse',
  '--path-format=absolute',
  '--show-toplevel',
  '--absolute-git-dir',
  '--git-path',
  'index',
  '--git-path',
  'objects',
  '--git-path',
  'info/exclude',
  '--show-object-format',
];
const GIT_BRANCH_ARGS = [
  'status',
  '--porcelain=v2',
  '--branch',
  '--show-stash',
  '--untracked-files=no',
  '--no-renames',
  '--ignore-submodules=all',
  '--',
  '.git',
];
const GIT_STATUS_ARGS = ['status', '--porcelain=v2', '--untracked-files=all', '--ignore-submodules=dirty'];
const GIT_DIFF_ARGS = [
  'diff',
  '--numstat',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
  '--ignore-submodules=all',
];
const GIT_BRANCH_OID = /^# branch\.oid ([0-9a-f]{40}|[0-9a-f]{64}|\(initial\))$/m;
const GIT_SAFE_CONFIG_KEYS =
  '^(core\\.(filemode|ignorecase|symlinks|trustctime|autocrlf|eol|precomposeunicode)|status\\.(renames|showuntrackedfiles)|diff\\.(algorithm|renames))$';
const GIT_SAFE_CONFIG_VALUES =
  /^(?:true|yes|on|1|false|no|off|0|input|lf|crlf|native|normal|all|copies|myers|minimal|patience|histogram)$/i;
const GIT_NUMSTAT_ROW = /^(\d+)\t(\d+)\t/;
const runGitAsync = promisify(execFile);

type GitCollectionContext = Pick<RuntimeContext, 'env' | 'homedir' | 'nowMs' | 'platform' | 'tmpdir'>;

interface GitCommand {
  readonly args: readonly string[];
  readonly env?: Record<string, string>;
}

interface GitRepositoryPaths {
  readonly worktree: string;
  readonly gitDir: string;
  readonly index: string;
  readonly objects: string;
  readonly excludes: string;
  readonly format: GitObjectFormat;
}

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
  let changedFiles = 0;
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
      changedFiles += 1;
      conflicted += 1;
    } else if (rawLine.startsWith('1 ') || rawLine.startsWith('2 ')) {
      changedFiles += 1;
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
      changedFiles += 1;
      untracked += 1;
    }
  }

  if (detached && branch === null && oid !== null && oid !== '(initial)') {
    branch = oid.slice(0, 7);
  }
  if (branch === null || branch.length === 0) return null;
  const dirty = changedFiles > 0;
  return {
    branch,
    detached,
    dirty,
    changedFiles,
    staged,
    unstaged,
    untracked,
    deleted,
    renamed,
    conflicted,
    stash,
    ahead,
    behind,
  };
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
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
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

function buildGitOptionsArgs(platform: NodeJS.Platform): string[] {
  return [
    '--no-pager',
    '--no-optional-locks',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.untrackedCache=false',
    '-c',
    'core.quotePath=false',
    '-c',
    'status.relativePaths=false',
    '-c',
    `core.hooksPath=${nullDeviceForPlatform(platform)}`,
  ];
}

function gitCommandOptions(cwd: string, ctx: Pick<RuntimeContext, 'env' | 'platform'>) {
  return {
    cwd,
    env: buildIsolatedGitEnv(ctx.env, ctx.platform),
    encoding: 'utf8' as const,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
  };
}

function parseRepositoryPaths(stdout: string): GitRepositoryPaths | null {
  const [worktree, gitDir, index, objects, excludes, format, end, ...extra] = stdout.split(/\r?\n/);
  if (format !== 'sha1' && format !== 'sha256') return null;
  if (end !== '' || extra.length > 0) return null;
  if (!worktree || !gitDir || !index || !objects || !excludes) return null;
  const paths = [worktree, gitDir, index, objects, excludes];
  if (paths.some((entry) => !path.isAbsolute(entry) || hasC0C1ControlChars(entry))) return null;
  return { worktree, gitDir, index, objects, excludes, format };
}

function gitSafeConfigArgs(stdout: string): string[] {
  const args: string[] = [];
  const allowedKeys = new RegExp(GIT_SAFE_CONFIG_KEYS);
  for (const row of stdout.split('\0')) {
    const [key, value, ...rest] = row.split('\n');
    if (key === undefined || value === undefined || rest.length > 0) continue;
    if (allowedKeys.test(key) && GIT_SAFE_CONFIG_VALUES.test(value)) args.push('-c', `${key}=${value}`);
  }
  return args;
}

function addGitDiffStats(state: RawGitState, stdout: string): RawGitState {
  let diffAdded = 0;
  let diffDeleted = 0;
  for (const line of stdout.split('\n')) {
    const match = GIT_NUMSTAT_ROW.exec(line);
    if (match === null) continue;
    diffAdded += Number(match[1]);
    diffDeleted += Number(match[2]);
  }
  return { ...state, diffAdded, diffDeleted };
}

function* readGitState(ctx: GitCollectionContext): Generator<GitCommand, RawGitState | null, string | null> {
  const discovery = yield { args: GIT_REPO_ARGS };
  const paths = discovery === null ? null : parseRepositoryPaths(discovery);
  if (paths === null) return null;

  const isolated = createGitIsolation(paths.worktree, ctx);
  try {
    // Keep upstream and stash metadata, but give the source repository no worktree files or index to filter.
    const branch = yield {
      args: [`--git-dir=${paths.gitDir}`, `--work-tree=${isolated.emptyWorktree}`, ...GIT_BRANCH_ARGS],
      env: { GIT_INDEX_FILE: path.join(isolated.emptyWorktree, 'empty-index') },
    };
    if (branch === null) return null;
    const base = GIT_BRANCH_OID.exec(branch)?.[1];
    if (base === undefined) return null;

    isolated.writeHead(base === '(initial)' ? null : base, paths.format);
    const safeConfig = yield {
      args: [`--git-dir=${paths.gitDir}`, 'config', '--null', '--get-regexp', GIT_SAFE_CONFIG_KEYS],
    };
    const repoArgs = [
      `--git-dir=${isolated.repository}`,
      `--work-tree=${paths.worktree}`,
      '-c',
      `core.excludesFile=${paths.excludes}`,
      ...gitSafeConfigArgs(safeConfig ?? ''),
    ];
    const repoEnv = {
      GIT_INDEX_FILE: paths.index,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(paths.objects),
    };
    const changes = yield { args: [...repoArgs, ...GIT_STATUS_ARGS], env: repoEnv };
    if (changes === null) return null;
    const state = parseGitPorcelainV2(`${branch}${changes}`);
    if (state === null) return null;

    const hasTrackedChanges = state.staged + state.unstaged + state.renamed + state.conflicted > 0;
    let tracked = state;
    if (hasTrackedChanges) {
      const tree = base === '(initial)' ? createHash(paths.format).update('tree 0\0').digest('hex') : base;
      const diff = yield { args: [...repoArgs, ...GIT_DIFF_ARGS, '--end-of-options', tree, '--'], env: repoEnv };
      if (diff !== null) tracked = addGitDiffStats(state, diff);
    }

    const untrackedAdded =
      state.untracked > 0 ? countUntrackedLines(paths.worktree, extractUntrackedPaths(changes), ctx.platform) : 0;
    if (untrackedAdded === 0) return tracked;
    return {
      ...tracked,
      diffAdded: (tracked.diffAdded ?? 0) + untrackedAdded,
      diffDeleted: tracked.diffDeleted ?? 0,
    };
  } finally {
    isolated.close();
  }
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

export function collectGitState(cwd: string | null, ctx: GitCollectionContext): RawGitState | null {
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

  const commonArgs = buildGitOptionsArgs(ctx.platform);
  const options = gitCommandOptions(canonicalCwd, ctx);
  let state: RawGitState | null = null;
  try {
    const run = (command: GitCommand): string | null => {
      try {
        return execFileSync('git', [...commonArgs, ...command.args], {
          ...options,
          env: { ...options.env, ...command.env },
          stdio: ['ignore', 'pipe', 'ignore'],
        });
      } catch {
        return null;
      }
    };
    const commands = readGitState(ctx);
    let next = commands.next();
    while (!next.done) {
      next = commands.next(run(next.value));
    }
    state = next.value;
  } catch {
    // An unavailable isolation directory must not fall back to using workspace Git config.
  }

  writeGitCacheEntry(canonicalCwd, state, nowMs, meta);
  return state;
}

export async function collectGitStateAsync(
  cwd: string | null,
  ctx: GitCollectionContext,
  signal?: AbortSignal,
): Promise<RawGitState | null> {
  if (signal?.aborted || cwd === null || cwd.trim().length === 0) return null;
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

  const commonArgs = buildGitOptionsArgs(ctx.platform);
  const options = gitCommandOptions(canonicalCwd, ctx);
  let state: RawGitState | null = null;
  try {
    const run = async (command: GitCommand): Promise<string | null> => {
      if (signal?.aborted) return null;
      try {
        const pending = runGitAsync('git', [...commonArgs, ...command.args], {
          ...options,
          env: { ...options.env, ...command.env },
          signal,
        });
        pending.child.stdin?.end();
        return (await pending).stdout;
      } catch {
        return null;
      }
    };
    const commands = readGitState(ctx);
    let next = commands.next();
    while (!next.done) {
      if (signal?.aborted) {
        commands.return(null);
        return null;
      }
      next = commands.next(await run(next.value));
    }
    state = next.value;
  } catch {
    // An unavailable isolation directory must not fall back to using workspace Git config.
  }

  if (!signal?.aborted) {
    writeGitCacheEntry(canonicalCwd, state, ctx.nowMs(), meta);
  }
  return state;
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
