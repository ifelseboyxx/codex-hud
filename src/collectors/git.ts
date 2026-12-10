import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { promisify } from 'node:util';

import { isSameOrDescendantPath, toComparePath } from '../domain/path-policy.ts';
import type { RawGitState } from '../domain/session-state.ts';
import { hasC0C1ControlChars } from '../domain/text.ts';
import { lstatIfPresentSync } from '../platform/atomic-fs.ts';
import {
  type GitPreflightResult,
  preflightGitConfig,
  preflightGitConfigAsync,
} from '../platform/git-config-preflight.ts';
import { createGitIsolation } from '../platform/git-isolation.ts';
import { resolveCodexHome, type RuntimeContext } from '../platform/runtime-context.ts';
import {
  concatRawPath,
  isOutsideCodexHome,
  realpathExistingPrefixSync,
  realpathStrictSync,
} from '../platform/safe-path.ts';
import {
  addGitDiffStats,
  applySystemConfigBinding,
  buildGitCacheKey,
  buildGitOptionsArgs,
  buildIsolatedGitEnv,
  buildStrictComparisonEnv,
  GIT_CONFIG_PROBE_PATTERN,
  GIT_REPO_ARGS,
  isGitExitCodeOne,
  needsGitPathExpansion,
  nullDeviceForPlatform,
  parseGitPorcelainV2,
  parseRepositoryPaths,
  parseScopedGitConfig,
  resolveDefaultXdgIgnorePath,
  resolveExcludesPath,
  validateDiscoveredRepositoryPaths,
} from './git-env.ts';
import { countUntrackedLines, extractUntrackedPaths } from './git-untracked.ts';

const GIT_TIMEOUT_MS = 150;
const GIT_CACHE_TTL_MS = 2000;
const GIT_MAX_BUFFER_BYTES = 256 * 1024;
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
  '--no-color',
  '--numstat',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
  '--ignore-submodules=all',
];
const GIT_BRANCH_OID = /^# branch\.oid ([0-9a-f]{40}|[0-9a-f]{64}|\(initial\))$/m;
const runGitAsync = promisify(execFile);

type GitCollectionContext = Pick<RuntimeContext, 'env' | 'homedir' | 'nowMs' | 'platform' | 'tmpdir'> & {
  readonly gitTimeoutMs?: number;
};

interface GitCommand {
  readonly args: readonly string[];
  readonly env?: Record<string, string>;
  readonly replaceEnv?: boolean;
  readonly allowExitCode1?: boolean;
}

interface CachedGitEntry {
  readonly state: RawGitState | null;
  readonly fetchedAtMs: number;
  readonly headMtimeMs: number | null;
  readonly indexMtimeMs: number | null;
}

const gitMemoryCache = new Map<string, CachedGitEntry>();

export { parseGitPorcelainV2 };

function gitCommandOptions(
  cwd: string,
  ctx: Pick<GitCollectionContext, 'env' | 'platform' | 'gitTimeoutMs'>,
  preflight: Extract<GitPreflightResult, { readonly status: 'ok' }>,
) {
  return {
    cwd,
    env: applySystemConfigBinding(
      buildIsolatedGitEnv(ctx.env, ctx.platform),
      preflight.systemConfigBinding,
      ctx.platform,
    ),
    encoding: 'utf8' as const,
    timeout: ctx.gitTimeoutMs ?? GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    windowsHide: true,
  };
}

function* readGitState(
  canonicalCwd: string,
  ctx: GitCollectionContext,
  isolatedEnv: Readonly<Record<string, string>>,
  preflight: Extract<GitPreflightResult, { readonly status: 'ok' }>,
): Generator<GitCommand, RawGitState | null, string | null> {
  const codexHome = resolveCodexHome(ctx);
  const strictCompareEnv = buildStrictComparisonEnv(isolatedEnv, ctx.platform);
  const discoveryEnv = preflight.hostHasSafeDirectory ? isolatedEnv : strictCompareEnv;
  const discovery = yield { args: GIT_REPO_ARGS, env: discoveryEnv, replaceEnv: true };
  const rawPaths = discovery === null ? null : parseRepositoryPaths(discovery);
  const paths =
    rawPaths === null
      ? null
      : validateDiscoveredRepositoryPaths(
          rawPaths,
          canonicalCwd,
          {
            worktree: preflight.locatedWorktree,
            gitDir: preflight.locatedGitDir,
            commonDir: preflight.locatedCommonDir,
          },
          codexHome,
          ctx.platform,
        );
  if (paths === null || !preflight.verifyIdentities()) return null;

  const isolated = createGitIsolation(paths.worktree, ctx);
  try {
    // Keep upstream and stash metadata, but give the source repository no worktree files, index, or excludes to read.
    const branch = yield {
      args: [
        `--git-dir=${paths.gitDir}`,
        `--work-tree=${isolated.emptyWorktree}`,
        '-c',
        'core.excludesFile=',
        ...GIT_BRANCH_ARGS,
      ],
      env: { ...discoveryEnv, GIT_INDEX_FILE: path.join(isolated.emptyWorktree, 'empty-index') },
      replaceEnv: true,
    };
    if (branch === null) return null;
    const base = GIT_BRANCH_OID.exec(branch)?.[1];
    if (base === undefined) return null;

    isolated.writeHead(base === '(initial)' ? null : base, paths.format);
    isolated.writeInfoExclude(paths.excludes, paths.gitDir, paths.commonDir);
    const configProbe = yield {
      args: [
        `--git-dir=${paths.gitDir}`,
        'config',
        '--show-origin',
        '--includes',
        '--null',
        '--get-regexp',
        GIT_CONFIG_PROBE_PATTERN,
      ],
      allowExitCode1: true,
    };
    if (configProbe === null || !preflight.verifyIdentities()) return null;
    const parsedConfig = parseScopedGitConfig(configProbe, (originPath) => isolated.isAllowedConfigOrigin(originPath));
    if (parsedConfig.blockedOrigin) return null;

    let copiedExcludes: string | null = null;
    if (parsedConfig.excludesFile === undefined) {
      const xdgIgnore = resolveDefaultXdgIgnorePath(ctx.env, ctx.homedir, ctx.platform);
      copiedExcludes = isolated.writeExcludesFile(xdgIgnore, paths.gitDir, paths.commonDir);
    } else if (parsedConfig.excludesFile.length > 0 && !hasC0C1ControlChars(parsedConfig.excludesFile)) {
      const rawValue = parsedConfig.excludesFile;
      let resolved: string | null = null;
      if (needsGitPathExpansion(rawValue, ctx.platform)) {
        const expanded = yield {
          args: [
            `--git-dir=${isolated.repository}`,
            '-c',
            `core.excludesfile=${rawValue}`,
            'config',
            '--no-includes',
            '--null',
            '--type=path',
            '--get',
            'core.excludesfile',
          ],
          env: strictCompareEnv,
          replaceEnv: true,
        };
        if (expanded === null) return null;
        const cleanExpanded = expanded.replace(/\0$/, '');
        if (cleanExpanded.length === 0 || hasC0C1ControlChars(cleanExpanded)) return null;
        resolved = path.isAbsolute(cleanExpanded)
          ? cleanExpanded
          : concatRawPath(paths.worktree, cleanExpanded, ctx.platform);
      } else {
        resolved = resolveExcludesPath(rawValue, paths.worktree, ctx.env, ctx.homedir, ctx.platform);
      }
      if (resolved !== null) {
        copiedExcludes = isolated.writeExcludesFile(resolved, paths.gitDir, paths.commonDir);
      }
    }

    const repoArgs = [
      `--git-dir=${isolated.repository}`,
      `--work-tree=${paths.worktree}`,
      ...parsedConfig.safeArgs,
      '-c',
      `core.excludesFile=${copiedExcludes ?? ''}`,
    ];
    const repoEnv: Record<string, string> = {
      ...strictCompareEnv,
      GIT_INDEX_FILE: paths.index,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(paths.objects),
    };
    const changes = yield { args: [...repoArgs, ...GIT_STATUS_ARGS], env: repoEnv, replaceEnv: true };
    if (changes === null) return null;
    const state = parseGitPorcelainV2(`${branch}${changes}`);
    if (state === null) return null;

    const hasTrackedChanges = state.staged + state.unstaged + state.renamed + state.conflicted > 0;
    let tracked = state;
    if (hasTrackedChanges) {
      const tree = base === '(initial)' ? createHash(paths.format).update('tree 0\0').digest('hex') : base;
      const diff = yield {
        args: [...repoArgs, ...GIT_DIFF_ARGS, '--end-of-options', tree, '--'],
        env: repoEnv,
        replaceEnv: true,
      };
      if (diff !== null) tracked = addGitDiffStats(state, diff);
    }

    const untrackedAdded =
      state.untracked > 0
        ? countUntrackedLines(paths.worktree, extractUntrackedPaths(changes), ctx.platform, codexHome)
        : 0;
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
  try {
    const gitEntry = lstatIfPresentSync(path.join(cwd, '.git'));
    if (gitEntry === null || !gitEntry.isDirectory()) return { head: null, index: null };
    const head = lstatIfPresentSync(path.join(cwd, '.git', 'HEAD'));
    const index = lstatIfPresentSync(path.join(cwd, '.git', 'index'));
    return { head: head?.mtimeMs ?? null, index: index?.mtimeMs ?? null };
  } catch {
    return { head: null, index: null };
  }
}

function writeGitCacheEntry(
  cacheKey: string,
  state: RawGitState | null,
  fetchedAtMs: number,
  meta: { readonly head: number | null; readonly index: number | null },
): void {
  if (gitMemoryCache.has(cacheKey)) {
    gitMemoryCache.delete(cacheKey);
  } else if (gitMemoryCache.size >= 64) {
    const oldest = gitMemoryCache.keys().next().value;
    if (oldest !== undefined) gitMemoryCache.delete(oldest);
  }
  gitMemoryCache.set(cacheKey, {
    state,
    fetchedAtMs,
    headMtimeMs: meta.head,
    indexMtimeMs: meta.index,
  });
}

function readFreshGitCache(
  cacheKey: string,
  nowMs: number,
  meta: { readonly head: number | null; readonly index: number | null },
): { readonly hit: true; readonly state: RawGitState | null } | { readonly hit: false } {
  const cached = gitMemoryCache.get(cacheKey);
  if (
    cached !== undefined &&
    nowMs - cached.fetchedAtMs < GIT_CACHE_TTL_MS &&
    cached.headMtimeMs === meta.head &&
    cached.indexMtimeMs === meta.index
  ) {
    return { hit: true, state: cached.state };
  }
  return { hit: false };
}

function resolveCommandEnv(baseEnv: Record<string, string>, command: GitCommand): Record<string, string> {
  if (command.replaceEnv === true && command.env !== undefined) return command.env;
  return command.env === undefined ? baseEnv : { ...baseEnv, ...command.env };
}

export function collectGitState(cwd: string | null, ctx: GitCollectionContext): RawGitState | null {
  if (cwd === null || cwd.trim().length === 0) return null;
  const canonicalCwd = realpathExistingPrefixSync(cwd);
  const cacheKey = buildGitCacheKey(canonicalCwd, ctx.env, ctx.homedir, ctx.platform);
  const nowMs = ctx.nowMs();
  const meta = probeGitMetaMtimes(canonicalCwd);
  const cached = readFreshGitCache(cacheKey, nowMs, meta);
  if (cached.hit) return cached.state;

  let state: RawGitState | null = null;
  const preflight = preflightGitConfig(canonicalCwd, ctx);
  if (preflight.status === 'ok') {
    const commonArgs = buildGitOptionsArgs(ctx.platform);
    const options = gitCommandOptions(canonicalCwd, ctx, preflight);
    try {
      const run = (command: GitCommand): string | null => {
        try {
          return execFileSync(preflight.gitBinary, [...commonArgs, ...command.args], {
            ...options,
            env: resolveCommandEnv(options.env, command),
            stdio: ['ignore', 'pipe', 'ignore'],
          });
        } catch (err: unknown) {
          return command.allowExitCode1 === true && isGitExitCodeOne(err) ? '' : null;
        }
      };
      const commands = readGitState(canonicalCwd, ctx, options.env, preflight);
      let next = commands.next();
      while (!next.done) {
        next = commands.next(run(next.value));
      }
      state = next.value;
    } catch {
      // An unavailable isolation directory must not fall back to using workspace Git config.
    }
  }

  writeGitCacheEntry(cacheKey, state, nowMs, meta);
  return state;
}

export async function collectGitStateAsync(
  cwd: string | null,
  ctx: GitCollectionContext,
  signal?: AbortSignal,
): Promise<RawGitState | null> {
  if (signal?.aborted || cwd === null || cwd.trim().length === 0) return null;
  const canonicalCwd = realpathExistingPrefixSync(cwd);
  const cacheKey = buildGitCacheKey(canonicalCwd, ctx.env, ctx.homedir, ctx.platform);
  const nowMs = ctx.nowMs();
  const meta = probeGitMetaMtimes(canonicalCwd);
  const cached = readFreshGitCache(cacheKey, nowMs, meta);
  if (cached.hit) return cached.state;

  let state: RawGitState | null = null;
  const preflight = await preflightGitConfigAsync(canonicalCwd, ctx, { signal });
  if (signal?.aborted) return null;
  if (preflight.status === 'ok') {
    const commonArgs = buildGitOptionsArgs(ctx.platform);
    const options = gitCommandOptions(canonicalCwd, ctx, preflight);
    try {
      const run = async (command: GitCommand): Promise<string | null> => {
        if (signal?.aborted) return null;
        try {
          const pending = runGitAsync(preflight.gitBinary, [...commonArgs, ...command.args], {
            ...options,
            env: resolveCommandEnv(options.env, command),
            signal,
          });
          pending.child.stdin?.end();
          return (await pending).stdout;
        } catch (err: unknown) {
          return command.allowExitCode1 === true && isGitExitCodeOne(err) ? '' : null;
        }
      };
      const commands = readGitState(canonicalCwd, ctx, options.env, preflight);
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
  }

  if (!signal?.aborted) {
    writeGitCacheEntry(cacheKey, state, ctx.nowMs(), meta);
  }
  return state;
}

export function resolveGitRepoRoot(
  cwd: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform'> & { readonly gitTimeoutMs?: number },
): string | null {
  const targetCanonical = realpathExistingPrefixSync(cwd);
  const preflight = preflightGitConfig(targetCanonical, ctx);
  if (preflight.status !== 'ok') return null;
  const isolatedEnv = applySystemConfigBinding(
    buildIsolatedGitEnv(ctx.env, ctx.platform),
    preflight.systemConfigBinding,
    ctx.platform,
  );
  const cmdEnv = preflight.hostHasSafeDirectory ? isolatedEnv : buildStrictComparisonEnv(isolatedEnv, ctx.platform);
  try {
    const out = execFileSync(
      preflight.gitBinary,
      [
        '--no-optional-locks',
        '-c',
        'safe.bareRepository=explicit',
        '-c',
        `core.hooksPath=${nullDeviceForPlatform(ctx.platform)}`,
        'rev-parse',
        '--show-toplevel',
      ],
      {
        cwd: targetCanonical,
        env: cmdEnv,
        encoding: 'utf8',
        timeout: ctx.gitTimeoutMs ?? GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim();
    if (out.length === 0 || !preflight.verifyIdentities()) return null;
    const repoRoot = realpathStrictSync(out);
    if (repoRoot === null) return null;
    const codexHome = resolveCodexHome(ctx);
    if (
      !isOutsideCodexHome(repoRoot, codexHome, ctx.platform) ||
      !isSameOrDescendantPath(repoRoot, targetCanonical, ctx.platform) ||
      toComparePath(repoRoot, ctx.platform) !== toComparePath(preflight.locatedWorktree, ctx.platform)
    ) {
      return null;
    }
    return repoRoot;
  } catch {
    return null;
  }
}
