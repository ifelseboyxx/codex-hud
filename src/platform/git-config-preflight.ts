import path from 'node:path';

import { extractGitConfigDirectives } from '../domain/git-config-parser.ts';
import { isSameOrDescendantPath, toComparePath } from '../domain/path-policy.ts';
import {
  collectHostConfigSources,
  isNullDevicePath,
  locateLocalGitDirs,
  type PreflightBudget,
  readBoundedStrictUtf8,
  resolveGitExecutable,
  type SystemConfigBinding,
} from './git-config-sources.ts';
import { type RuntimeContext, resolveCodexHome, resolveEffectiveHome } from './runtime-context.ts';
import {
  concatRawPath,
  lstatSafeSync,
  readlinkSafeSync,
  realpathExistingPrefixSync,
  resolveStepByStepPath,
} from './safe-path.ts';

const MAX_GIT_CONFIG_BYTES = 256 * 1024;
const MAX_LOCAL_INCLUDE_DEPTH = 3;
const MAX_HOST_INCLUDE_DEPTH = 5;
const MAX_PREFLIGHT_FILES = 32;
const MAX_PREFLIGHT_TARGETS = 64;
const MAX_PREFLIGHT_STEPS = 1024;

interface ConfigScopePolicy {
  readonly mode: 'local' | 'host';
  readonly allowedRoots: readonly string[];
  readonly maxDepth: number;
  readonly codexHome: string;
  readonly effectiveHome: string;
  readonly platform: NodeJS.Platform;
  readonly expectedWorktree: string;
  readonly locatedGitDir: string;
}

interface ConfigWalkState {
  readonly policy: ConfigScopePolicy;
  readonly ancestors: Set<string>;
  readonly validated: Set<string>;
  readonly budget: PreflightBudget;
  hostHasSafeDirectory: boolean;
}

export type GitPreflightResult =
  | { readonly status: 'none' }
  | { readonly status: 'unsafe' }
  | {
      readonly status: 'ok';
      readonly gitBinary: string;
      readonly systemConfigBinding: SystemConfigBinding;
      readonly locatedWorktree: string;
      readonly locatedGitDir: string;
      readonly locatedCommonDir: string;
      readonly hostHasSafeDirectory: boolean;
      readonly verifyIdentities: () => boolean;
    };

function isRawAbsolute(rawPath: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') {
    return rawPath.startsWith('/') || rawPath.startsWith('\\') || /^[A-Za-z]:[/\\]/.test(rawPath);
  }
  return rawPath.startsWith('/');
}

function rawDirname(rawPath: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const idx = Math.max(rawPath.lastIndexOf('/'), rawPath.lastIndexOf('\\'));
    if (idx < 0) return '.';
    if (idx === 0) return rawPath[0] ?? '\\';
    if (idx === 2 && /^[A-Za-z]:/.test(rawPath)) return rawPath.slice(0, 3);
    return rawPath.slice(0, idx);
  }
  const idx = rawPath.lastIndexOf('/');
  if (idx < 0) return '.';
  if (idx === 0) return '/';
  return rawPath.slice(0, idx);
}

function validateWorktreeDirective(rawWorktree: string, state: ConfigWalkState): boolean {
  const { policy, budget } = state;
  if (budget.signal?.aborted) return false;
  budget.targetsChecked += 1;
  if (budget.targetsChecked > MAX_PREFLIGHT_TARGETS) return false;
  if (rawWorktree.startsWith('~') || rawWorktree.startsWith('%(prefix)/')) return false;
  const resolved = resolveStepByStepPath(policy.locatedGitDir, rawWorktree, {
    codexHome: policy.codexHome,
    platform: policy.platform,
    observedLinks: budget.observedLinks,
    stepBudget: budget.stepBudget,
    signal: budget.signal,
  });
  if (resolved.status === 'invalid') return false;
  if (policy.mode === 'host') return true;
  if (resolved.status !== 'exists' || !resolved.stat.isDirectory()) return false;
  return toComparePath(resolved.realPath, policy.platform) === toComparePath(policy.expectedWorktree, policy.platform);
}

function expandTargetForPolicy(rawTarget: string, policy: ConfigScopePolicy): string | null {
  if (rawTarget.startsWith('%(prefix)/')) return null;
  if (!rawTarget.startsWith('~')) return rawTarget;
  if (policy.mode === 'local') return null;
  if (rawTarget === '~') return policy.effectiveHome;
  if (rawTarget.startsWith('~/') || (policy.platform === 'win32' && rawTarget.startsWith('~\\'))) {
    return concatRawPath(policy.effectiveHome, rawTarget.slice(2), policy.platform);
  }
  return null;
}

function* validateConfigNode(
  baseDir: string,
  rawTarget: string,
  depth: number,
  state: ConfigWalkState,
): Generator<void, boolean, void> {
  yield;
  const { policy, ancestors, validated, budget } = state;
  if (budget.signal?.aborted || depth > policy.maxDepth) return false;
  budget.targetsChecked += 1;
  if (budget.targetsChecked > MAX_PREFLIGHT_TARGETS) return false;
  if (isNullDevicePath(rawTarget, policy.platform)) return true;

  const effectiveRaw = expandTargetForPolicy(rawTarget, policy);
  if (effectiveRaw === null) return false;

  const openPath = isRawAbsolute(effectiveRaw, policy.platform)
    ? effectiveRaw
    : concatRawPath(baseDir, effectiveRaw, policy.platform);
  const nextOpenBase = rawDirname(openPath, policy.platform);

  const walk = resolveStepByStepPath(baseDir, effectiveRaw, {
    codexHome: policy.codexHome,
    platform: policy.platform,
    forbidSymlinkRoots: policy.mode === 'local' ? policy.allowedRoots : [],
    forbidLeafSymlink: policy.mode === 'local',
    observedLinks: budget.observedLinks,
    stepBudget: budget.stepBudget,
    signal: budget.signal,
  });
  if (walk.status === 'invalid') return false;
  if (walk.status === 'missing') {
    if (policy.mode === 'local') {
      const underAllowed = policy.allowedRoots.some((rootDir) =>
        isSameOrDescendantPath(rootDir, walk.resolvedPath, policy.platform),
      );
      if (!underAllowed) return false;
    }
    budget.missingPaths.add(walk.resolvedPath);
    return true;
  }

  if (isNullDevicePath(walk.realPath, policy.platform)) return true;
  if (walk.stat.isSymbolicLink() || !walk.stat.isFile()) return false;
  if (policy.mode === 'local') {
    const underAllowed = policy.allowedRoots.some((rootDir) =>
      isSameOrDescendantPath(rootDir, walk.realPath, policy.platform),
    );
    if (!underAllowed) return false;
  }
  if (ancestors.has(walk.realPath)) return false;
  const visitKey = `${nextOpenBase}\0${walk.realPath}`;
  if (validated.has(visitKey)) return true;

  budget.filesRead += 1;
  if (budget.filesRead > MAX_PREFLIGHT_FILES) return false;

  const read = readBoundedStrictUtf8(walk.realPath, MAX_GIT_CONFIG_BYTES, policy.codexHome, policy.platform, budget);
  if (read === null) return false;

  const directives = extractGitConfigDirectives(read.text);
  if (directives === null) return false;
  if (policy.mode === 'host' && directives.hasSafeDirectory) state.hostHasSafeDirectory = true;
  for (const wt of directives.worktreeValues) {
    yield;
    if (!validateWorktreeDirective(wt, state)) return false;
  }

  ancestors.add(walk.realPath);
  try {
    for (const childTarget of directives.includeTargets) {
      if (!(yield* validateConfigNode(nextOpenBase, childTarget, depth + 1, state))) return false;
    }
  } finally {
    ancestors.delete(walk.realPath);
  }
  validated.add(visitKey);
  return true;
}

function verifyPreflightIdentities(budget: PreflightBudget): boolean {
  for (const identity of budget.identities.values()) {
    const stRes = lstatSafeSync(identity.realPath);
    if (!stRes.ok || stRes.stat === null || stRes.stat.isSymbolicLink() || !stRes.stat.isFile()) return false;
    if (
      stRes.stat.dev !== identity.dev ||
      stRes.stat.ino !== identity.ino ||
      stRes.stat.size !== identity.size ||
      stRes.stat.mtimeMs !== identity.mtimeMs
    ) {
      return false;
    }
  }
  for (const [linkPath, expectedRawTarget] of budget.observedLinks) {
    const stRes = lstatSafeSync(linkPath);
    if (!stRes.ok || stRes.stat === null || !stRes.stat.isSymbolicLink()) return false;
    if (readlinkSafeSync(linkPath) !== expectedRawTarget) return false;
  }
  for (const missingPath of budget.missingPaths) {
    const stRes = lstatSafeSync(missingPath);
    if (!stRes.ok || stRes.stat !== null) return false;
  }
  return true;
}

function* runPreflightGenerator(
  cwd: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform'>,
  signal?: AbortSignal,
): Generator<void, GitPreflightResult, void> {
  if (signal?.aborted) return { status: 'unsafe' };
  const codexHome = resolveCodexHome(ctx);
  const budget: PreflightBudget = {
    filesRead: 0,
    targetsChecked: 0,
    totalBytes: 0,
    stepBudget: { remaining: MAX_PREFLIGHT_STEPS },
    identities: new Map(),
    observedLinks: new Map(),
    missingPaths: new Set(),
    signal,
  };
  const located = locateLocalGitDirs(cwd, codexHome, ctx.platform, budget);
  if (located.status !== 'ok') return located;

  const gitExec = resolveGitExecutable(ctx.env, ctx.platform);
  if (gitExec === null) return { status: 'unsafe' };

  const effectiveHome = resolveEffectiveHome(ctx.env, ctx.homedir, ctx.platform);
  const localState: ConfigWalkState = {
    policy: {
      mode: 'local',
      allowedRoots: [...new Set([located.worktree, located.gitDir, located.commonDir])],
      maxDepth: MAX_LOCAL_INCLUDE_DEPTH,
      codexHome,
      effectiveHome,
      platform: ctx.platform,
      expectedWorktree: located.worktree,
      locatedGitDir: located.gitDir,
    },
    ancestors: new Set(),
    validated: new Set(),
    budget,
    hostHasSafeDirectory: false,
  };
  const localCandidates = [
    path.join(located.commonDir, 'config'),
    path.join(located.gitDir, 'config.worktree'),
    ...(located.commonDir !== located.gitDir ? [path.join(located.gitDir, 'config')] : []),
  ];
  for (const cfgPath of localCandidates) {
    if (!(yield* validateConfigNode(path.dirname(cfgPath), path.basename(cfgPath), 0, localState))) {
      return { status: 'unsafe' };
    }
  }

  const hostResult = collectHostConfigSources(ctx, effectiveHome, gitExec, budget);
  if (hostResult === null) return { status: 'unsafe' };
  const canonicalCwd = realpathExistingPrefixSync(cwd);
  const hostState: ConfigWalkState = {
    policy: {
      mode: 'host',
      allowedRoots: [],
      maxDepth: MAX_HOST_INCLUDE_DEPTH,
      codexHome,
      effectiveHome,
      platform: ctx.platform,
      expectedWorktree: located.worktree,
      locatedGitDir: located.gitDir,
    },
    ancestors: new Set(),
    validated: new Set(),
    budget,
    hostHasSafeDirectory: false,
  };
  for (const src of hostResult.sources) {
    if (!(yield* validateConfigNode(canonicalCwd, src, 0, hostState))) return { status: 'unsafe' };
  }

  return {
    status: 'ok',
    gitBinary: gitExec.binPath,
    systemConfigBinding: hostResult.systemConfigBinding,
    locatedWorktree: located.worktree,
    locatedGitDir: located.gitDir,
    locatedCommonDir: located.commonDir,
    hostHasSafeDirectory: hostState.hostHasSafeDirectory,
    verifyIdentities: () => verifyPreflightIdentities(budget),
  };
}

export function preflightGitConfig(
  cwd: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform'>,
  options: { readonly signal?: AbortSignal } = {},
): GitPreflightResult {
  try {
    const gen = runPreflightGenerator(cwd, ctx, options.signal);
    let step = gen.next();
    while (!step.done) {
      step = gen.next();
    }
    return step.value;
  } catch {
    return { status: 'unsafe' };
  }
}

export async function preflightGitConfigAsync(
  cwd: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform'>,
  options: { readonly signal?: AbortSignal } = {},
): Promise<GitPreflightResult> {
  try {
    const gen = runPreflightGenerator(cwd, ctx, options.signal);
    let step = gen.next();
    while (!step.done) {
      if (options.signal?.aborted) {
        gen.return({ status: 'unsafe' });
        return { status: 'unsafe' };
      }
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
      if (options.signal?.aborted) {
        gen.return({ status: 'unsafe' });
        return { status: 'unsafe' };
      }
      step = gen.next();
    }
    return step.value;
  } catch {
    return { status: 'unsafe' };
  }
}
