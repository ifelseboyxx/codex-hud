import { createHash } from 'node:crypto';
import { type Dirent, opendirSync } from 'node:fs';
import path from 'node:path';

import { ROLLOUT_CACHE_PREFIX } from '../../domain/path-policy.ts';
import type { RawRateLimits } from '../../domain/session-state.ts';
import {
  lstatIfPresentSync,
  readRegularFileRangeSync,
  readRegularJsonBoundedSync,
  writeHudCacheFile,
} from '../../platform/atomic-fs.ts';
import { resolveSafeCodexReadPath } from '../../platform/safe-path.ts';
import { parseCachedRolloutAccumulator } from './cache-schema.ts';
import { foldRolloutJsonLine } from './parser.ts';
import {
  createEmptyRolloutAccumulator,
  extractMcpsFromAccumulator,
  extractToolsFromAccumulator,
  type RolloutAccumulator,
} from './types.ts';

const PREFIX_HASH_BYTES = 4096;
const MAX_HOT_SCAN_BYTES = 4 * 1024 * 1024;
const MAX_CACHE_BYTES = 512 * 1024;
const MAX_FALLBACK_FILES = 12;
const MAX_DIR_SCAN_ENTRIES = 5000;

export interface RolloutTelemetrySnapshot {
  readonly acc: RolloutAccumulator;
  readonly tools: ReturnType<typeof extractToolsFromAccumulator>;
  readonly mcps: ReturnType<typeof extractMcpsFromAccumulator>;
  readonly skills: ReturnType<typeof Object.values<RolloutAccumulator['skills'][string]>>;
  readonly agents: ReturnType<typeof Object.values<RolloutAccumulator['agents'][string]>>;
}

export interface ReadRolloutOptions {
  readonly codexHome: string;
  readonly hudCacheDir: string;
  readonly platform?: NodeJS.Platform;
  readonly enableCache?: boolean;
}

function hashRolloutCacheKey(safePath: string): string {
  return createHash('sha256').update(safePath).digest('hex').slice(0, 24);
}

function loadCachedAccumulator(cacheFile: string, platform: NodeJS.Platform): RolloutAccumulator | null {
  const raw = readRegularJsonBoundedSync(cacheFile, MAX_CACHE_BYTES, { requirePrivateMode: true, platform });
  return parseCachedRolloutAccumulator(raw);
}

function scanBufferLines(acc: RolloutAccumulator, buf: Buffer, skipLeadingPartial: boolean): number {
  let cursor = 0;
  if (skipLeadingPartial) {
    const firstNl = buf.indexOf(0x0a);
    if (firstNl === -1) return 0;
    cursor = firstNl + 1;
  }
  let consumed = cursor;
  while (cursor < buf.length) {
    const nlIdx = buf.indexOf(0x0a, cursor);
    if (nlIdx === -1) break;
    const lineBuf = buf.subarray(cursor, nlIdx);
    const trimmed =
      lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d ? lineBuf.subarray(0, lineBuf.length - 1) : lineBuf;
    foldRolloutJsonLine(acc, trimmed.toString('utf8'));
    cursor = nlIdx + 1;
    consumed = cursor;
  }
  return consumed;
}

export function readRolloutTelemetry(
  rolloutPath: string,
  options: ReadRolloutOptions,
): RolloutTelemetrySnapshot | null {
  const platform = options.platform ?? process.platform;
  const safePath = resolveSafeCodexReadPath(options.codexHome, rolloutPath, { platform });
  if (safePath === null) return null;

  const prefixSlice = readRegularFileRangeSync(safePath, 0, PREFIX_HASH_BYTES, { platform });
  if (prefixSlice === null) return null;
  const fileSize = prefixSlice.stat.size;
  const prefixHash = createHash('sha256').update(prefixSlice.buffer).digest('hex');

  const cacheFile = path.join(options.hudCacheDir, `${ROLLOUT_CACHE_PREFIX}${hashRolloutCacheKey(safePath)}.json`);
  let acc: RolloutAccumulator | null =
    options.enableCache !== false ? loadCachedAccumulator(cacheFile, platform) : null;

  if (acc !== null && (acc.prefixHash !== prefixHash || fileSize < acc.offset)) {
    acc = null;
  }

  let dirty = false;
  if (acc === null) {
    acc = createEmptyRolloutAccumulator();
    acc.prefixHash = prefixHash;
    const startOffset = fileSize > MAX_HOT_SCAN_BYTES ? fileSize - MAX_HOT_SCAN_BYTES : 0;
    const slice = readRegularFileRangeSync(safePath, startOffset, fileSize - startOffset, { platform });
    if (slice === null) return null;
    const consumed = scanBufferLines(acc, slice.buffer, startOffset > 0);
    acc.offset = startOffset + consumed;
    dirty = true;
  } else if (fileSize > acc.offset) {
    const delta = fileSize - acc.offset;
    const readStart = delta > MAX_HOT_SCAN_BYTES ? fileSize - MAX_HOT_SCAN_BYTES : acc.offset;
    const skipPartial = readStart > acc.offset;
    const slice = readRegularFileRangeSync(safePath, readStart, fileSize - readStart, { platform });
    if (slice !== null) {
      const consumed = scanBufferLines(acc, slice.buffer, skipPartial);
      acc.offset = readStart + consumed;
      dirty = true;
    }
  }

  if (dirty && options.enableCache !== false) {
    try {
      writeHudCacheFile(cacheFile, JSON.stringify(acc), {
        codexHome: options.codexHome,
        hudRoot: options.hudCacheDir,
        platform,
        maxBytes: MAX_CACHE_BYTES,
      });
    } catch {
      // Cache persistence is best-effort.
    }
  }

  return {
    acc,
    tools: extractToolsFromAccumulator(acc),
    mcps: extractMcpsFromAccumulator(acc),
    skills: Object.values(acc.skills),
    agents: Object.values(acc.agents),
  };
}

function forEachDirEntryBounded(dirPath: string, limit: number, visit: (entry: Dirent) => boolean | void): void {
  let dir: ReturnType<typeof opendirSync>;
  try {
    dir = opendirSync(dirPath);
  } catch {
    return;
  }
  try {
    let count = 0;
    while (count < limit) {
      const entry = dir.readSync();
      if (entry === null) break;
      count += 1;
      if (visit(entry) === false) break;
    }
  } finally {
    try {
      dir.closeSync();
    } catch {
      // Ignore close failure on directory handle.
    }
  }
}

function collectRecentRolloutFiles(sessionsDir: string, maxFiles: number): Array<{ path: string; mtimeMs: number }> {
  const results: Array<{ path: string; mtimeMs: number }> = [];
  let scanned = 0;
  const listDesc = (dir: string): string[] => {
    const names: string[] = [];
    forEachDirEntryBounded(dir, MAX_DIR_SCAN_ENTRIES, (d) => {
      if (!d.isSymbolicLink() && d.isDirectory()) names.push(String(d.name));
    });
    return names.sort().reverse();
  };
  for (const year of listDesc(sessionsDir).slice(0, 2)) {
    for (const month of listDesc(path.join(sessionsDir, year)).slice(0, 3)) {
      for (const day of listDesc(path.join(sessionsDir, year, month)).slice(0, 14)) {
        const dayDir = path.join(sessionsDir, year, month, day);
        forEachDirEntryBounded(dayDir, MAX_DIR_SCAN_ENTRIES - scanned, (entry) => {
          scanned += 1;
          if (entry.isSymbolicLink() || !entry.isFile()) return;
          const name = String(entry.name);
          if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) return;
          const abs = path.join(dayDir, name);
          const st = lstatIfPresentSync(abs);
          if (st !== null && !st.isSymbolicLink() && st.isFile()) {
            results.push({ path: abs, mtimeMs: st.mtimeMs });
          }
          if (results.length >= maxFiles * 2) return false;
        });
        if (results.length >= maxFiles * 2 || scanned >= MAX_DIR_SCAN_ENTRIES) break;
      }
      if (results.length >= maxFiles * 2 || scanned >= MAX_DIR_SCAN_ENTRIES) break;
    }
    if (results.length >= maxFiles * 2 || scanned >= MAX_DIR_SCAN_ENTRIES) break;
  }
  return results.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
}

export function scanLatestCrossSessionRateLimits(options: ReadRolloutOptions): RawRateLimits | null {
  const sessionsDir = path.join(options.codexHome, 'sessions');
  const candidates = collectRecentRolloutFiles(sessionsDir, MAX_FALLBACK_FILES);
  for (const item of candidates) {
    const snap = readRolloutTelemetry(item.path, options);
    if (snap?.acc.rateLimits !== null && snap?.acc.rateLimits !== undefined) {
      return {
        ...snap.acc.rateLimits,
        isCrossSessionFallback: true,
      };
    }
  }
  return null;
}
