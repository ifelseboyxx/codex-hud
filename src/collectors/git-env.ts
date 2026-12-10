import path from 'node:path';

import { nonEmptyStr } from '../domain/guards.ts';
import { isSameOrDescendantPath, toComparePath } from '../domain/path-policy.ts';
import type { RawGitState } from '../domain/session-state.ts';
import { hasC0C1ControlChars, sanitizeTerminalLabel } from '../domain/text.ts';
import type { SystemConfigBinding } from '../platform/git-config-sources.ts';
import type { GitObjectFormat } from '../platform/git-isolation.ts';
import { getEnvValue, resolveEffectiveHome } from '../platform/runtime-context.ts';
import {
  concatRawPath,
  isOutsideCodexHome,
  realpathExistingPrefixSync,
  realpathStrictSync,
} from '../platform/safe-path.ts';

const SAFE_ENV_UPPER_KEYS = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'XDG_CONFIG_HOME',
  'SYSTEMROOT',
  'COMSPEC',
]);

const PRESERVED_GIT_CONFIG_ENV_KEYS = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM']);

const GIT_CACHE_ENV_KEYS = [
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'XDG_CONFIG_HOME',
  'CODEX_HOME',
  'PATH',
  'PROGRAMDATA',
] as const;

const GIT_SAFE_CONFIG_KEYS = [
  'core.filemode',
  'core.ignorecase',
  'core.symlinks',
  'core.trustctime',
  'core.autocrlf',
  'core.eol',
  'core.precomposeunicode',
  'status.renames',
  'status.showuntrackedfiles',
  'diff.algorithm',
  'diff.renames',
] as const;

const GIT_SAFE_CONFIG_KEY_SET: ReadonlySet<string> = new Set(GIT_SAFE_CONFIG_KEYS);
const GIT_SAFE_BOOLEAN_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'core.filemode',
  'core.ignorecase',
  'core.symlinks',
  'core.trustctime',
  'core.autocrlf',
  'core.precomposeunicode',
  'status.renames',
  'diff.renames',
]);
const GIT_SAFE_CONFIG_VALUES =
  /^(?:true|yes|on|1|false|no|off|0|input|lf|crlf|native|normal|all|copies|myers|minimal|patience|histogram)$/i;

export const GIT_CONFIG_PROBE_PATTERN: string = `^(${[...GIT_SAFE_CONFIG_KEYS, 'core.excludesfile']
  .map((key) => key.replace(/\./g, '\\.'))
  .join('|')})$`;

export interface ParsedGitConfigProbe {
  readonly safeArgs: readonly string[];
  readonly excludesFile: string | undefined;
  readonly blockedOrigin: boolean;
}

export function nullDeviceForPlatform(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

export function buildIsolatedGitEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const isolated: Record<string, string> = {
    LANG: 'C',
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_ATTR_NOSYSTEM: '1',
  };
  for (const [key, val] of Object.entries(env)) {
    if (val === undefined) continue;
    const lookupKey = platform === 'win32' ? key.toUpperCase() : key;
    if (PRESERVED_GIT_CONFIG_ENV_KEYS.has(lookupKey)) {
      isolated[key] = val;
    } else if (SAFE_ENV_UPPER_KEYS.has(lookupKey) && nonEmptyStr(val) !== undefined) {
      isolated[key] = val;
    }
  }
  return isolated;
}

export function applySystemConfigBinding(
  isolatedEnv: Readonly<Record<string, string>>,
  binding: SystemConfigBinding,
  platform: NodeJS.Platform,
): Record<string, string> {
  const bound: Record<string, string> = {};
  for (const [key, val] of Object.entries(isolatedEnv)) {
    const lookupKey = platform === 'win32' ? key.toUpperCase() : key;
    if (lookupKey === 'GIT_CONFIG_SYSTEM' || lookupKey === 'GIT_CONFIG_NOSYSTEM') continue;
    bound[key] = val;
  }
  if (binding.mode === 'nosystem') {
    bound.GIT_CONFIG_NOSYSTEM = '1';
  } else {
    bound.GIT_CONFIG_SYSTEM = binding.path;
  }
  return bound;
}

export function buildStrictComparisonEnv(
  isolatedEnv: Readonly<Record<string, string>>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const strict: Record<string, string> = {};
  for (const [key, val] of Object.entries(isolatedEnv)) {
    const lookupKey = platform === 'win32' ? key.toUpperCase() : key;
    if (PRESERVED_GIT_CONFIG_ENV_KEYS.has(lookupKey)) continue;
    strict[key] = val;
  }
  strict.GIT_CONFIG_GLOBAL = nullDeviceForPlatform(platform);
  strict.GIT_CONFIG_NOSYSTEM = '1';
  return strict;
}

export function buildGitCacheKey(
  canonicalCwd: string,
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const parts = [canonicalCwd, homedir];
  for (const key of GIT_CACHE_ENV_KEYS) {
    const val = getEnvValue(env, key, platform);
    parts.push(val === undefined ? '<unset>' : `=${val}`);
  }
  return parts.join('\0');
}

export function isGitExitCodeOne(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as { killed?: unknown; signal?: unknown; status?: unknown; code?: unknown };
  if (record.killed === true) return false;
  if (record.signal !== undefined && record.signal !== null) return false;
  return record.status === 1 || record.code === 1;
}

export function parseScopedGitConfig(
  stdout: string,
  isOriginAllowed?: (originFilePath: string) => boolean,
): ParsedGitConfigProbe {
  const safeValues = new Map<string, string>();
  let excludesFile: string | undefined;
  const parts = stdout.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const origin = parts[i];
    const entry = parts[i + 1];
    if (origin === undefined || entry === undefined || entry.length === 0) continue;
    if (isOriginAllowed !== undefined && origin.startsWith('file:')) {
      if (!isOriginAllowed(origin.slice('file:'.length))) {
        return { safeArgs: [], excludesFile: undefined, blockedOrigin: true };
      }
    }
    const nl = entry.indexOf('\n');
    const key = nl === -1 ? entry : entry.slice(0, nl);
    const value = nl === -1 ? '' : entry.slice(nl + 1);
    if (key === 'core.excludesfile') {
      if (nl !== -1) excludesFile = value;
      continue;
    }
    if (nl === -1) {
      if (GIT_SAFE_BOOLEAN_CONFIG_KEYS.has(key)) safeValues.set(key, 'true');
      continue;
    }
    if (GIT_SAFE_CONFIG_KEY_SET.has(key) && GIT_SAFE_CONFIG_VALUES.test(value)) {
      safeValues.set(key, value);
    }
  }
  const safeArgs: string[] = [];
  for (const [key, value] of safeValues) {
    safeArgs.push('-c', `${key}=${value}`);
  }
  return { safeArgs, excludesFile, blockedOrigin: false };
}

export function needsGitPathExpansion(rawValue: string, platform: NodeJS.Platform = process.platform): boolean {
  return rawValue.startsWith('%(prefix)/') || (platform === 'win32' ? /^~[^/\\]/ : /^~[^/]/).test(rawValue);
}

export function resolveExcludesPath(
  rawValue: string,
  worktree: string,
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
  platform: NodeJS.Platform,
): string {
  if (rawValue === '~' || rawValue.startsWith('~/') || (platform === 'win32' && rawValue.startsWith('~\\'))) {
    const home = resolveEffectiveHome(env, homedir, platform);
    return rawValue === '~' ? home : concatRawPath(home, rawValue.slice(2), platform);
  }
  if (path.isAbsolute(rawValue)) return rawValue;
  return concatRawPath(worktree, rawValue, platform);
}

export function resolveDefaultXdgIgnorePath(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string,
  platform: NodeJS.Platform,
): string {
  const xdgConfigHome = nonEmptyStr(getEnvValue(env, 'XDG_CONFIG_HOME', platform));
  if (xdgConfigHome !== undefined) {
    return concatRawPath(xdgConfigHome, platform === 'win32' ? 'git\\ignore' : 'git/ignore', platform);
  }
  return concatRawPath(
    resolveEffectiveHome(env, homedir, platform),
    platform === 'win32' ? '.config\\git\\ignore' : '.config/git/ignore',
    platform,
  );
}

const GIT_NUMSTAT_ROW = /^(\d+)\t(\d+)\t/;

export const GIT_REPO_ARGS: readonly string[] = [
  'rev-parse',
  '--path-format=absolute',
  '--show-toplevel',
  '--absolute-git-dir',
  '--git-common-dir',
  '--git-path',
  'index',
  '--git-path',
  'objects',
  '--show-object-format',
];

export interface GitRepositoryPaths {
  readonly worktree: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly index: string;
  readonly objects: string;
  readonly excludes: string;
  readonly format: GitObjectFormat;
}

export function parseRepositoryPaths(stdout: string): GitRepositoryPaths | null {
  const [worktree, gitDir, commonDir, index, objects, format, end, ...extra] = stdout.split(/\r?\n/);
  if (format !== 'sha1' && format !== 'sha256') return null;
  if (end !== '' || extra.length > 0) return null;
  if (!worktree || !gitDir || !commonDir || !index || !objects) return null;
  const paths = [worktree, gitDir, commonDir, index, objects];
  if (paths.some((entry) => !path.isAbsolute(entry) || hasC0C1ControlChars(entry))) return null;
  return {
    worktree,
    gitDir,
    commonDir,
    index,
    objects,
    excludes: path.join(commonDir, 'info', 'exclude'),
    format,
  };
}

export function validateDiscoveredRepositoryPaths(
  paths: GitRepositoryPaths,
  canonicalCwd: string,
  located: { readonly worktree: string; readonly gitDir: string; readonly commonDir: string },
  codexHome: string,
  platform: NodeJS.Platform,
): GitRepositoryPaths | null {
  const realWorktree = realpathStrictSync(paths.worktree);
  const realGitDir = realpathStrictSync(paths.gitDir);
  const realCommonDir = realpathStrictSync(paths.commonDir);
  if (realWorktree === null || realGitDir === null || realCommonDir === null) return null;
  if (
    toComparePath(realWorktree, platform) !== toComparePath(located.worktree, platform) ||
    toComparePath(realGitDir, platform) !== toComparePath(located.gitDir, platform) ||
    toComparePath(realCommonDir, platform) !== toComparePath(located.commonDir, platform) ||
    !isSameOrDescendantPath(realWorktree, canonicalCwd, platform)
  ) {
    return null;
  }
  const realIndex = realpathExistingPrefixSync(paths.index);
  const realObjects = realpathExistingPrefixSync(paths.objects);
  const excludes = path.join(realCommonDir, 'info', 'exclude');
  const checked = [realWorktree, realGitDir, realCommonDir, realIndex, realObjects, excludes];
  if (checked.some((entry) => !isOutsideCodexHome(entry, codexHome, platform))) return null;
  return {
    worktree: realWorktree,
    gitDir: realGitDir,
    commonDir: realCommonDir,
    index: realIndex,
    objects: realObjects,
    excludes,
    format: paths.format,
  };
}

export function addGitDiffStats(state: RawGitState, stdout: string): RawGitState {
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

export function buildGitOptionsArgs(platform: NodeJS.Platform): string[] {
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
    'safe.bareRepository=explicit',
    '-c',
    `core.hooksPath=${nullDeviceForPlatform(platform)}`,
    '-c',
    'diff.external=',
  ];
}
