import { lstatSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

import { getErrCode } from '../domain/guards.ts';
import { isAllowedCodexRelativePath, isSameOrDescendantPath, toPosixPath } from '../domain/path-policy.ts';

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

export function realpathStrictSync(targetPath: string): string | null {
  try {
    return realpathSync(targetPath);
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
      const real = realpathSync(cur);
      return tail.length > 0 ? path.join(real, ...tail) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return resolved;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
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
    canonicalCodex = realpathSync(codexHome);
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
    const realTarget = realpathSync(candidate);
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
    realWs = realpathSync(workspace);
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
        const realFile = realpathSync(absPath);
        ok = isSameOrDescendantPath(realWs, realFile, platform);
      }
    } catch {
      ok = false;
    }
    cache.set(absPath, ok);
    return ok;
  };
}
