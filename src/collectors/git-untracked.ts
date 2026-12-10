import path from 'node:path';

import { isSameOrDescendantPath, toComparePath } from '../domain/path-policy.ts';
import { lstatIfPresentSync, readRegularBufferBoundedSync } from '../platform/atomic-fs.ts';
import { isOutsideCodexHome, realpathStrictSync } from '../platform/safe-path.ts';

const MAX_UNTRACKED_ENTRIES = 200;
const MAX_UNTRACKED_FILES = 50;
const MAX_UNTRACKED_FILE_BYTES = 256 * 1024;
const MAX_UNTRACKED_TOTAL_BYTES = 2 * 1024 * 1024;

const ESCAPED_BYTE: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
  '"': 0x22,
  '\\': 0x5c,
};

export function unquoteGitPath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length;) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      const oct = inner.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(Number.parseInt(oct, 8));
        i += 4;
        continue;
      }
      const next = inner[i + 1] ?? '';
      const mapped = ESCAPED_BYTE[next];
      if (mapped !== undefined) {
        bytes.push(mapped);
        i += 2;
        continue;
      }
    }
    const cp = inner.codePointAt(i);
    if (cp === undefined) break;
    const width = cp > 0xffff ? 2 : 1;
    for (const b of Buffer.from(String.fromCodePoint(cp), 'utf8')) bytes.push(b);
    i += width;
  }
  return Buffer.from(bytes).toString('utf8');
}

export function extractUntrackedPaths(porcelainOutput: string): string[] {
  const paths: string[] = [];
  for (const line of porcelainOutput.split(/\r?\n/)) {
    if (!line.startsWith('? ')) continue;
    const raw = line.slice(2);
    if (raw.length === 0 || raw.endsWith('/')) continue;
    const decoded = unquoteGitPath(raw);
    if (decoded.length > 0 && !decoded.endsWith('/')) paths.push(decoded);
  }
  return paths;
}

export function countBufferLines(buf: Buffer): number {
  if (buf.length === 0 || buf.includes(0)) return 0;
  let lines = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) lines += 1;
  }
  return buf[buf.length - 1] === 0x0a ? lines : lines + 1;
}

export function countUntrackedLines(
  repoRoot: string,
  relPaths: readonly string[],
  platform: NodeJS.Platform,
  codexHome?: string,
): number {
  if (relPaths.length === 0) return 0;
  const realRoot = realpathStrictSync(path.resolve(repoRoot));
  if (realRoot === null) return 0;
  if (codexHome !== undefined && !isOutsideCodexHome(realRoot, codexHome, platform)) return 0;
  const compareRoot = toComparePath(realRoot, platform);

  let entriesInspected = 0;
  let filesChecked = 0;
  let totalBytes = 0;
  let addedLines = 0;

  for (const rel of relPaths) {
    if (entriesInspected >= MAX_UNTRACKED_ENTRIES || filesChecked >= MAX_UNTRACKED_FILES) break;
    entriesInspected += 1;
    if (rel.length === 0 || rel.includes('\0') || path.isAbsolute(rel)) continue;

    const candidate = path.resolve(realRoot, rel);
    if (!isSameOrDescendantPath(realRoot, candidate, platform) || toComparePath(candidate, platform) === compareRoot) {
      continue;
    }

    const parentReal = realpathStrictSync(path.dirname(candidate));
    if (parentReal === null || !isSameOrDescendantPath(realRoot, parentReal, platform)) continue;

    const canonicalTarget = path.join(parentReal, path.basename(candidate));
    if (codexHome !== undefined && !isOutsideCodexHome(canonicalTarget, codexHome, platform)) continue;
    let stat;
    try {
      stat = lstatIfPresentSync(canonicalTarget);
    } catch {
      continue;
    }
    if (stat === null || stat.isSymbolicLink() || !stat.isFile()) continue;
    if (stat.size > MAX_UNTRACKED_FILE_BYTES) continue;
    if (totalBytes + stat.size > MAX_UNTRACKED_TOTAL_BYTES) break;

    filesChecked += 1;
    if (stat.size === 0) continue;

    const buf = readRegularBufferBoundedSync(canonicalTarget, MAX_UNTRACKED_FILE_BYTES, { platform });
    if (buf === null) continue;
    totalBytes += buf.length;
    addedLines += countBufferLines(buf);
  }

  return addedLines;
}
