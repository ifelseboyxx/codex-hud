import { lstatSync, readlinkSync, realpathSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';

import { getErrCode } from '../domain/guards.ts';
import {
  isAllowedCodexRelativePath,
  isSameOrDescendantPath,
  toComparePath,
  toPosixPath,
} from '../domain/path-policy.ts';
import { hasC0C1ControlChars } from '../domain/text.ts';

function isSameOrDescendantByFileId(parentDir: string, targetPath: string): boolean {
  let parentStat: ReturnType<typeof statSync>;
  try {
    parentStat = statSync(parentDir, { bigint: true });
  } catch {
    return false;
  }
  let cur = path.resolve(targetPath);
  while (true) {
    try {
      const st = statSync(cur, { bigint: true });
      if (st.dev === parentStat.dev && st.ino === parentStat.ino) return true;
    } catch {
      // Walk up until an existing ancestor is found.
    }
    const next = path.dirname(cur);
    if (next === cur) return false;
    cur = next;
  }
}

function realpathNativeSync(targetPath: string): string {
  // OS realpath (GetFinalPathNameByHandleW / realpath(3)) expands non-symlink aliases like Windows 8.3 names to match Git.
  return typeof realpathSync.native === 'function' ? realpathSync.native(targetPath) : realpathSync(targetPath);
}

export function realpathStrictSync(targetPath: string): string | null {
  try {
    return realpathNativeSync(targetPath);
  } catch {
    return null;
  }
}

export function realpathExistingPrefixSync(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  const tail: string[] = [];
  let cur = resolved;
  while (true) {
    try {
      const real = realpathNativeSync(cur);
      return tail.length > 0 ? path.join(real, ...tail) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

export function areNestedRealPaths(pathA: string, pathB: string, platform: NodeJS.Platform): boolean {
  const canonA = realpathExistingPrefixSync(pathA);
  const canonB = realpathExistingPrefixSync(pathB);
  return isSameOrDescendantPath(canonA, canonB, platform) || isSameOrDescendantPath(canonB, canonA, platform);
}

export function assertNotInsideCodexHome(
  targetPath: string,
  codexHome: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const canonicalCodex = realpathExistingPrefixSync(codexHome);
  const canonicalTarget = realpathExistingPrefixSync(targetPath);
  if (
    isSameOrDescendantPath(canonicalCodex, canonicalTarget, platform) ||
    isSameOrDescendantByFileId(canonicalCodex, canonicalTarget)
  ) {
    throw new Error(`Refusing write inside Codex Home boundary: ${targetPath}`);
  }
}

export function isOutsideCodexHome(targetPath: string, codexHome: string, platform: NodeJS.Platform): boolean {
  try {
    assertNotInsideCodexHome(targetPath, codexHome, platform);
    return true;
  } catch {
    return false;
  }
}

const MAX_SYMLINK_HOPS = 40;

export interface PathStepBudget {
  remaining: number;
}

export type StepByStepPathResult =
  | { readonly status: 'invalid' }
  | { readonly status: 'missing'; readonly resolvedPath: string }
  | { readonly status: 'exists'; readonly realPath: string; readonly stat: Stats };

export interface StepByStepPathOptions {
  readonly codexHome: string;
  readonly platform: NodeJS.Platform;
  readonly forbidSymlinkRoots?: readonly string[];
  readonly forbidLeafSymlink?: boolean;
  readonly forbidDirectParentSymlink?: boolean;
  readonly observedLinks?: Map<string, string>;
  readonly stepBudget?: PathStepBudget;
  readonly signal?: AbortSignal;
}

export function lstatSafeSync(
  targetPath: string,
): { readonly ok: true; readonly stat: Stats | null } | { readonly ok: false } {
  try {
    return { ok: true, stat: lstatSync(targetPath) };
  } catch (err) {
    const code = getErrCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: true, stat: null };
    return { ok: false };
  }
}

export function readlinkSafeSync(targetPath: string): string | null {
  try {
    return readlinkSync(targetPath);
  } catch {
    return null;
  }
}

export function concatRawPath(prefix: string, suffix: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    const cleanPrefix = prefix.replace(/[/\\]+$/, '');
    const cleanSuffix = suffix.replace(/^[/\\]+/, '');
    if (cleanPrefix.length === 0) return `\\${cleanSuffix}`;
    if (cleanSuffix.length === 0) return /^[A-Za-z]:$/.test(cleanPrefix) ? `${cleanPrefix}\\` : cleanPrefix;
    return `${cleanPrefix}\\${cleanSuffix}`;
  }
  const cleanPrefix = prefix.replace(/\/+$/, '');
  const cleanSuffix = suffix.replace(/^\/+/, '');
  if (cleanPrefix.length === 0) return `/${cleanSuffix}`;
  if (cleanSuffix.length === 0) return cleanPrefix;
  return `${cleanPrefix}/${cleanSuffix}`;
}

type WalkToken = { readonly kind: 'seg'; readonly name: string } | { readonly kind: 'markViaSymlink' };

function hasRemainingParentToken(stack: readonly WalkToken[]): boolean {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const tok = stack[i];
    if (tok?.kind === 'seg' && tok.name === '..') return true;
  }
  return false;
}

function isLeafRemaining(stack: readonly WalkToken[]): boolean {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const tok = stack[i];
    if (tok?.kind === 'seg' && tok.name !== '' && tok.name !== '.') return false;
  }
  return true;
}

function pushSegmentsReversed(stack: WalkToken[], segments: readonly string[]): void {
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    stack.push({ kind: 'seg', name: segments[i] ?? '' });
  }
}

function splitAbsoluteRawPath(
  rawPath: string,
  platform: NodeJS.Platform,
  fallbackRoot: string,
): { readonly startDir: string; readonly segments: readonly string[]; readonly isAbsolute: boolean } | null {
  if (rawPath.length === 0 || rawPath.includes('\0') || hasC0C1ControlChars(rawPath)) return null;
  if (platform === 'win32') {
    if (rawPath.startsWith('\\\\') || rawPath.startsWith('//')) return null;
    if (/^[A-Za-z]:/.test(rawPath)) {
      if (!/^[A-Za-z]:[/\\]/.test(rawPath)) return null;
      return {
        startDir: `${rawPath.slice(0, 2)}${path.sep}`,
        segments: rawPath.slice(3).split(/[/\\]/),
        isAbsolute: true,
      };
    }
    if (rawPath.startsWith('/') || rawPath.startsWith('\\')) {
      return { startDir: fallbackRoot, segments: rawPath.slice(1).split(/[/\\]/), isAbsolute: true };
    }
    return { startDir: '', segments: rawPath.split(/[/\\]/), isAbsolute: false };
  }
  if (rawPath.startsWith('/')) {
    return { startDir: '/', segments: rawPath.slice(1).split('/'), isAbsolute: true };
  }
  return { startDir: '', segments: rawPath.split('/'), isAbsolute: false };
}

function splitInitialRawPath(
  baseDir: string,
  rawPath: string,
  platform: NodeJS.Platform,
): { readonly startDir: string; readonly segments: readonly string[]; readonly isRoot: boolean } | null {
  const baseRoot = platform === 'win32' ? path.parse(baseDir).root || path.sep : '/';
  const direct = splitAbsoluteRawPath(rawPath, platform, baseRoot);
  if (direct === null) return null;
  if (direct.isAbsolute) return { startDir: direct.startDir, segments: direct.segments, isRoot: true };
  const baseParsed = splitAbsoluteRawPath(baseDir, platform, baseRoot);
  if (baseParsed !== null && baseParsed.isAbsolute) {
    return { startDir: baseParsed.startDir, segments: [...baseParsed.segments, ...direct.segments], isRoot: true };
  }
  return { startDir: baseDir, segments: direct.segments, isRoot: false };
}

function canonicalizeRootStartDir(
  startDir: string,
  isRoot: boolean,
  codexHome: string,
  platform: NodeJS.Platform,
): string | null {
  if (!isRoot) return startDir;
  const canonical = realpathStrictSync(startDir);
  if (canonical === null) return startDir;
  if (canonical !== startDir && !isOutsideCodexHome(canonical, codexHome, platform)) return null;
  return canonical;
}

function canonicalizeNonSymlinkStep(
  parentDir: string,
  nextPath: string,
  observedStat: Stats,
  codexHome: string,
  platform: NodeJS.Platform,
): string | null {
  const canonicalNext = realpathStrictSync(nextPath);
  if (canonicalNext === null) return null;
  if (canonicalNext === nextPath) return nextPath;
  if (!isOutsideCodexHome(canonicalNext, codexHome, platform)) return null;
  if (toComparePath(path.dirname(canonicalNext), platform) !== toComparePath(parentDir, platform)) return null;
  try {
    const nextBig = lstatSync(nextPath, { bigint: true });
    const canonBig = lstatSync(canonicalNext, { bigint: true });
    if (nextBig.isSymbolicLink() || canonBig.isSymbolicLink()) return null;
    if (nextBig.dev !== canonBig.dev || nextBig.ino !== canonBig.ino) return null;
    if (Number(nextBig.dev) !== observedStat.dev || Number(nextBig.ino) !== observedStat.ino) return null;
    return canonicalNext;
  } catch {
    return null;
  }
}

export function resolveStepByStepPath(
  baseDir: string,
  rawPath: string,
  options: StepByStepPathOptions,
): StepByStepPathResult {
  const { codexHome, platform, stepBudget, signal } = options;
  if (signal?.aborted) return { status: 'invalid' };
  const split = splitInitialRawPath(baseDir, rawPath, platform);
  if (split === null) return { status: 'invalid' };
  const initialDir = canonicalizeRootStartDir(split.startDir, split.isRoot, codexHome, platform);
  if (initialDir === null) return { status: 'invalid' };

  const canonicalForbidRoots: string[] = [];
  for (const rootDir of options.forbidSymlinkRoots ?? []) {
    const realRoot = realpathStrictSync(rootDir);
    if (realRoot === null) return { status: 'invalid' };
    canonicalForbidRoots.push(realRoot);
  }

  const frames: Array<{ readonly dir: string; readonly viaSymlink: boolean }> = [
    { dir: initialDir, viaSymlink: false },
  ];
  const pending: WalkToken[] = [];
  pushSegmentsReversed(pending, split.segments);

  let missing = false;
  let symlinkHops = 0;
  while (pending.length > 0) {
    if (signal?.aborted) return { status: 'invalid' };
    const token = pending.pop()!;
    if (token.kind === 'markViaSymlink') {
      const current = frames[frames.length - 1]!;
      frames[frames.length - 1] = { dir: current.dir, viaSymlink: true };
      continue;
    }
    const seg = token.name;
    if (seg === '' || seg === '.') continue;
    if (stepBudget !== undefined) {
      stepBudget.remaining -= 1;
      if (stepBudget.remaining < 0) return { status: 'invalid' };
    }
    const top = frames[frames.length - 1]!;
    if (seg === '..') {
      if (missing) return { status: 'invalid' };
      const parentDir = path.dirname(top.dir);
      if (!isOutsideCodexHome(parentDir, codexHome, platform)) return { status: 'invalid' };
      if (frames.length > 1 && frames[frames.length - 2]?.dir === parentDir) {
        frames.pop();
      } else {
        frames.length = 0;
        frames.push({ dir: parentDir, viaSymlink: false });
      }
      continue;
    }
    if (missing) {
      if (hasRemainingParentToken(pending)) return { status: 'invalid' };
      const nextMissing = path.join(top.dir, seg);
      if (!isOutsideCodexHome(nextMissing, codexHome, platform)) return { status: 'invalid' };
      frames.push({ dir: nextMissing, viaSymlink: false });
      continue;
    }
    const isLeaf = isLeafRemaining(pending);
    if (isLeaf && options.forbidDirectParentSymlink === true && top.viaSymlink) {
      return { status: 'invalid' };
    }
    const next = path.join(top.dir, seg);
    if (!isOutsideCodexHome(next, codexHome, platform)) return { status: 'invalid' };
    const stRes = lstatSafeSync(next);
    if (!stRes.ok) return { status: 'invalid' };
    if (stRes.stat === null) {
      if (hasRemainingParentToken(pending)) return { status: 'invalid' };
      missing = true;
      frames.push({ dir: next, viaSymlink: false });
      continue;
    }
    if (stRes.stat.isSymbolicLink()) {
      symlinkHops += 1;
      if (symlinkHops > MAX_SYMLINK_HOPS) return { status: 'invalid' };
      if (canonicalForbidRoots.some((rootDir) => isSameOrDescendantPath(rootDir, top.dir, platform))) {
        return { status: 'invalid' };
      }
      if (options.forbidLeafSymlink === true && isLeaf) return { status: 'invalid' };
      const rawLinkTarget = readlinkSafeSync(next);
      if (rawLinkTarget === null) return { status: 'invalid' };
      const fallbackRoot = platform === 'win32' ? path.parse(top.dir).root || path.sep : '/';
      const parsedTarget = splitAbsoluteRawPath(rawLinkTarget, platform, fallbackRoot);
      if (parsedTarget === null) return { status: 'invalid' };
      options.observedLinks?.set(next, rawLinkTarget);
      if (parsedTarget.isAbsolute) {
        const targetStart = canonicalizeRootStartDir(parsedTarget.startDir, true, codexHome, platform);
        if (targetStart === null) return { status: 'invalid' };
        frames.length = 0;
        frames.push({ dir: targetStart, viaSymlink: false });
      }
      pending.push({ kind: 'markViaSymlink' });
      pushSegmentsReversed(pending, parsedTarget.segments);
      continue;
    }
    const canonicalNext = canonicalizeNonSymlinkStep(top.dir, next, stRes.stat, codexHome, platform);
    if (canonicalNext === null) return { status: 'invalid' };
    frames.push({ dir: canonicalNext, viaSymlink: false });
  }

  const finalPath = frames[frames.length - 1]!.dir;
  if (missing) {
    if (!isOutsideCodexHome(realpathExistingPrefixSync(finalPath), codexHome, platform)) return { status: 'invalid' };
    return { status: 'missing', resolvedPath: finalPath };
  }
  if (!isOutsideCodexHome(finalPath, codexHome, platform)) return { status: 'invalid' };
  const finalStat = lstatSafeSync(finalPath);
  if (!finalStat.ok || finalStat.stat === null) return { status: 'invalid' };
  return { status: 'exists', realPath: finalPath, stat: finalStat.stat };
}

export function assertInsideHudRoot(
  targetPath: string,
  hudRoot: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const canonicalRoot = realpathExistingPrefixSync(hudRoot);
  const canonicalTarget = realpathExistingPrefixSync(targetPath);
  const stringDescendant =
    isSameOrDescendantPath(canonicalRoot, canonicalTarget, platform) && canonicalTarget !== canonicalRoot;
  const idDescendant =
    !stringDescendant &&
    canonicalTarget !== canonicalRoot &&
    isSameOrDescendantByFileId(canonicalRoot, path.dirname(canonicalTarget));
  if (!stringDescendant && !idDescendant) {
    throw new Error(`Refusing Hud Home operation outside allowed root: ${targetPath}`);
  }
}

function verifyNoSymlinkSegmentsUnderRoot(rootCanonical: string, targetAbs: string): boolean {
  const rel = path.relative(rootCanonical, targetAbs);
  if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  const parts = rel.split(path.sep).filter((p) => p.length > 0);
  let cur = rootCanonical;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) return false;
    } catch (err) {
      const code = getErrCode(err);
      if (code === 'ENOENT' || code === 'ENOTDIR') return false;
      return false;
    }
  }
  return true;
}

export function resolveSafeCodexReadPath(
  codexHome: string,
  relOrAbsPath: string,
  options: { readonly allowHooksJson?: boolean; readonly platform?: NodeJS.Platform } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  if (relOrAbsPath.length === 0 || relOrAbsPath.includes('\0')) return null;

  let canonicalCodex: string;
  try {
    canonicalCodex = realpathNativeSync(codexHome);
  } catch {
    return null;
  }

  const resolvedCodex = path.resolve(codexHome);
  let candidate: string;
  if (path.isAbsolute(relOrAbsPath)) {
    const resolvedTarget = path.resolve(relOrAbsPath);
    const rawRel = path.relative(resolvedCodex, resolvedTarget);
    if (rawRel.length > 0 && !rawRel.startsWith('..') && !path.isAbsolute(rawRel)) {
      candidate = path.resolve(canonicalCodex, rawRel);
    } else {
      candidate = resolvedTarget;
    }
  } else {
    candidate = path.resolve(canonicalCodex, relOrAbsPath);
  }
  const rel = path.relative(canonicalCodex, candidate);
  if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) return null;

  const relPosix = toPosixPath(rel);
  if (!isAllowedCodexRelativePath(relPosix, { allowHooksJson: options.allowHooksJson })) {
    return null;
  }
  if (!verifyNoSymlinkSegmentsUnderRoot(canonicalCodex, candidate)) {
    return null;
  }

  try {
    const realTarget = realpathNativeSync(candidate);
    if (!isSameOrDescendantPath(canonicalCodex, realTarget, platform)) return null;
    return realTarget;
  } catch {
    return null;
  }
}

export function createWorkspaceRegularFileChecker(
  workspace: string | undefined,
  platform: NodeJS.Platform = process.platform,
): (absPath: string) => boolean {
  if (workspace === undefined || workspace.length === 0) {
    return () => false;
  }
  let realWs: string;
  try {
    realWs = realpathNativeSync(workspace);
  } catch {
    return () => false;
  }
  const cache = new Map<string, boolean>();
  return (absPath: string): boolean => {
    const cached = cache.get(absPath);
    if (cached !== undefined) return cached;
    let ok = false;
    try {
      const st = lstatSync(absPath);
      if (!st.isSymbolicLink() && st.isFile()) {
        const realFile = realpathNativeSync(absPath);
        ok = isSameOrDescendantPath(realWs, realFile, platform);
      }
    } catch {
      ok = false;
    }
    cache.set(absPath, ok);
    return ok;
  };
}
