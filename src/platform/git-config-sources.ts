import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import path from 'node:path';

import { nonEmptyStr } from '../domain/guards.ts';
import { decodeStrictUtf8, readRegularFileRangeSync } from './atomic-fs.ts';
import { getEnvValue, type RuntimeContext } from './runtime-context.ts';
import {
  concatRawPath,
  isOutsideCodexHome,
  lstatSafeSync,
  type PathStepBudget,
  realpathExistingPrefixSync,
  realpathStrictSync,
  resolveStepByStepPath,
} from './safe-path.ts';

const MAX_PREFLIGHT_TOTAL_BYTES = 1024 * 1024;
const MAX_GIT_POINTER_BYTES = 4 * 1024;
const MAX_PATH_SEARCH_ENTRIES = 64;

export interface ConfigFileIdentity {
  readonly realPath: string;
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface PreflightBudget {
  filesRead: number;
  targetsChecked: number;
  totalBytes: number;
  readonly stepBudget: PathStepBudget;
  readonly identities: Map<string, ConfigFileIdentity>;
  readonly observedLinks: Map<string, string>;
  readonly missingPaths: Set<string>;
  readonly signal?: AbortSignal;
}

export interface GitExecutableInfo {
  readonly binPath: string;
  readonly realBinPath: string;
}

export type SystemConfigBinding = { readonly mode: 'nosystem' } | { readonly mode: 'explicit'; readonly path: string };

export type LocatedGitDirs =
  | { readonly status: 'none' }
  | { readonly status: 'unsafe' }
  | { readonly status: 'ok'; readonly worktree: string; readonly gitDir: string; readonly commonDir: string };

export function isNullDevicePath(targetPath: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? targetPath.toUpperCase() === 'NUL' : targetPath === '/dev/null';
}

export function readBoundedStrictUtf8(
  filePath: string,
  maxBytes: number,
  codexHome: string,
  platform: NodeJS.Platform,
  budget: PreflightBudget,
  expectedId?: { readonly dev: number; readonly ino: number },
): { readonly text: string; readonly bytes: number } | null {
  if (budget.signal?.aborted) return null;
  if (!isOutsideCodexHome(filePath, codexHome, platform)) return null;
  const remaining = MAX_PREFLIGHT_TOTAL_BYTES - budget.totalBytes;
  const limit = Math.min(maxBytes, remaining);
  if (limit < 0) return null;

  const res = readRegularFileRangeSync(filePath, 0, limit + 1, { platform });
  if (res === null || res.stat.size > limit || res.buffer.byteLength > limit) return null;
  if (expectedId !== undefined && (res.stat.dev !== expectedId.dev || res.stat.ino !== expectedId.ino)) {
    return null;
  }
  let text: string;
  try {
    text = decodeStrictUtf8(res.buffer);
  } catch {
    return null;
  }
  budget.totalBytes += res.buffer.byteLength;
  budget.identities.set(filePath, {
    realPath: filePath,
    dev: res.stat.dev,
    ino: res.stat.ino,
    size: res.stat.size,
    mtimeMs: res.stat.mtimeMs,
  });
  return { text, bytes: res.buffer.byteLength };
}

function isExecutableFileSync(binPath: string, platform: NodeJS.Platform): boolean {
  try {
    const st = statSync(binPath);
    if (!st.isFile()) return false;
    if (platform !== 'win32') accessSync(binPath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveGitExecutable(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): GitExecutableInfo | null {
  const rawPath = getEnvValue(env, 'PATH', platform);
  const dirs =
    rawPath !== undefined
      ? rawPath.split(path.delimiter).slice(0, MAX_PATH_SEARCH_ENTRIES)
      : platform === 'win32'
        ? []
        : ['/usr/bin', '/bin'];
  const binName = platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of dirs) {
    if (dir.length === 0) continue;
    const binPath = path.join(dir, binName);
    if (!isExecutableFileSync(binPath, platform)) continue;
    const realBinPath = realpathStrictSync(binPath);
    if (realBinPath === null) continue;
    return { binPath, realBinPath };
  }
  return null;
}

function resolveGitPointerDir(
  canonGitEntry: string,
  expectedId: { readonly dev: number; readonly ino: number },
  realWorktree: string,
  codexHome: string,
  platform: NodeJS.Platform,
  budget: PreflightBudget,
): string | null {
  const read = readBoundedStrictUtf8(canonGitEntry, MAX_GIT_POINTER_BYTES, codexHome, platform, budget, expectedId);
  const ptr = read?.text.trim() ?? '';
  if (!ptr.startsWith('gitdir:')) return null;
  const rawDir = ptr.slice('gitdir:'.length).trim();
  const walked = resolveStepByStepPath(realWorktree, rawDir, {
    codexHome,
    platform,
    forbidSymlinkRoots: [realWorktree],
    observedLinks: budget.observedLinks,
    stepBudget: budget.stepBudget,
    signal: budget.signal,
  });
  return walked.status === 'exists' && walked.stat.isDirectory() ? walked.realPath : null;
}

function resolveCommonDir(
  realGitDir: string,
  codexHome: string,
  platform: NodeJS.Platform,
  budget: PreflightBudget,
): string | null {
  const commonFile = path.join(realGitDir, 'commondir');
  const commonStRes = lstatSafeSync(commonFile);
  if (!commonStRes.ok) return null;
  if (commonStRes.stat === null) {
    budget.missingPaths.add(commonFile);
    return realGitDir;
  }
  if (commonStRes.stat.isSymbolicLink() || !commonStRes.stat.isFile()) return null;
  const read = readBoundedStrictUtf8(commonFile, MAX_GIT_POINTER_BYTES, codexHome, platform, budget, {
    dev: commonStRes.stat.dev,
    ino: commonStRes.stat.ino,
  });
  const rawCommon = read?.text.trim() ?? '';
  const walked = resolveStepByStepPath(realGitDir, rawCommon, {
    codexHome,
    platform,
    observedLinks: budget.observedLinks,
    stepBudget: budget.stepBudget,
    signal: budget.signal,
  });
  return walked.status === 'exists' && walked.stat.isDirectory() ? walked.realPath : null;
}

export function locateLocalGitDirs(
  cwd: string,
  codexHome: string,
  platform: NodeJS.Platform,
  budget: PreflightBudget,
): LocatedGitDirs {
  let cur = realpathExistingPrefixSync(cwd);
  while (true) {
    if (budget.signal?.aborted) return { status: 'unsafe' };
    budget.stepBudget.remaining -= 1;
    if (budget.stepBudget.remaining < 0) return { status: 'unsafe' };

    const gitEntry = path.join(cur, '.git');
    const stRes = lstatSafeSync(gitEntry);
    if (!stRes.ok) return { status: 'unsafe' };
    const st = stRes.stat;
    if (st === null) {
      budget.missingPaths.add(gitEntry);
      const parent = path.dirname(cur);
      if (parent === cur) return { status: 'none' };
      cur = parent;
      continue;
    }
    if (st.isSymbolicLink()) return { status: 'unsafe' };
    const realWorktree = realpathStrictSync(cur);
    if (realWorktree === null || !isOutsideCodexHome(realWorktree, codexHome, platform)) return { status: 'unsafe' };
    const canonGitEntry = path.join(realWorktree, '.git');
    if (!isOutsideCodexHome(canonGitEntry, codexHome, platform)) return { status: 'unsafe' };

    let realGitDir: string | null = null;
    if (st.isDirectory()) {
      const verifyDir = lstatSafeSync(canonGitEntry);
      if (
        verifyDir.ok &&
        verifyDir.stat !== null &&
        !verifyDir.stat.isSymbolicLink() &&
        verifyDir.stat.isDirectory() &&
        verifyDir.stat.dev === st.dev &&
        verifyDir.stat.ino === st.ino
      ) {
        realGitDir = canonGitEntry;
      }
    } else if (st.isFile()) {
      realGitDir = resolveGitPointerDir(
        canonGitEntry,
        { dev: st.dev, ino: st.ino },
        realWorktree,
        codexHome,
        platform,
        budget,
      );
    }
    if (realGitDir === null) return { status: 'unsafe' };

    const realCommonDir = resolveCommonDir(realGitDir, codexHome, platform, budget);
    if (realCommonDir === null) return { status: 'unsafe' };
    return { status: 'ok', worktree: realWorktree, gitDir: realGitDir, commonDir: realCommonDir };
  }
}

function parseGitNoSystem(raw: string | undefined): 'enabled' | 'disabled' | 'invalid' {
  if (raw === undefined) return 'disabled';
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === '' || trimmed === '0' || trimmed === 'false' || trimmed === 'no' || trimmed === 'off') {
    return 'disabled';
  }
  if (trimmed === '1' || trimmed === 'true' || trimmed === 'yes' || trimmed === 'on') return 'enabled';
  if (/^-?\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10) !== 0 ? 'enabled' : 'disabled';
  return 'invalid';
}

function buildDefaultSystemConfigCandidates(
  env: Readonly<Record<string, string | undefined>>,
  gitExec: GitExecutableInfo,
  platform: NodeJS.Platform,
): string[] {
  const candidates = new Set<string>([
    path.resolve(path.dirname(gitExec.binPath), '..', 'etc', 'gitconfig'),
    path.resolve(path.dirname(gitExec.realBinPath), '..', 'etc', 'gitconfig'),
  ]);
  if (platform !== 'win32') {
    candidates.add('/etc/gitconfig');
  } else {
    const programData = nonEmptyStr(getEnvValue(env, 'PROGRAMDATA', platform));
    if (programData !== undefined) candidates.add(concatRawPath(programData, 'Git\\config', platform));
  }
  return [...candidates];
}

export function collectHostConfigSources(
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform'>,
  effectiveHome: string,
  gitExec: GitExecutableInfo,
  budget: PreflightBudget,
): { readonly sources: readonly string[]; readonly systemConfigBinding: SystemConfigBinding } | null {
  const { env, platform } = ctx;
  const sources: string[] = [];
  let systemConfigBinding: SystemConfigBinding = { mode: 'nosystem' };

  const noSystem = parseGitNoSystem(getEnvValue(env, 'GIT_CONFIG_NOSYSTEM', platform));
  if (noSystem === 'invalid') return null;
  if (noSystem === 'disabled') {
    const explicitSystem = getEnvValue(env, 'GIT_CONFIG_SYSTEM', platform);
    if (explicitSystem !== undefined) {
      if (explicitSystem.length > 0 && !isNullDevicePath(explicitSystem, platform)) {
        sources.push(explicitSystem);
        systemConfigBinding = { mode: 'explicit', path: explicitSystem };
      }
    } else {
      for (const sysPath of buildDefaultSystemConfigCandidates(env, gitExec, platform)) {
        if (budget.signal?.aborted) return null;
        budget.stepBudget.remaining -= 1;
        if (budget.stepBudget.remaining < 0) return null;
        const stRes = lstatSafeSync(sysPath);
        if (!stRes.ok) return null;
        if (stRes.stat === null) {
          budget.missingPaths.add(sysPath);
          continue;
        }
        sources.push(sysPath);
        systemConfigBinding = { mode: 'explicit', path: sysPath };
        break;
      }
    }
  }

  const explicitGlobal = getEnvValue(env, 'GIT_CONFIG_GLOBAL', platform);
  if (explicitGlobal !== undefined) {
    if (explicitGlobal.length > 0 && !isNullDevicePath(explicitGlobal, platform)) sources.push(explicitGlobal);
  } else {
    const xdgConfigHome = nonEmptyStr(getEnvValue(env, 'XDG_CONFIG_HOME', platform));
    const gitConfigRel = platform === 'win32' ? 'git\\config' : 'git/config';
    const dotConfigRel = platform === 'win32' ? '.config\\git\\config' : '.config/git/config';
    const xdgGitConfig =
      xdgConfigHome !== undefined
        ? concatRawPath(xdgConfigHome, gitConfigRel, platform)
        : concatRawPath(effectiveHome, dotConfigRel, platform);
    sources.push(xdgGitConfig, concatRawPath(effectiveHome, '.gitconfig', platform));
  }
  return { sources, systemConfigBinding };
}
