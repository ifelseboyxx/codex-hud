import {
  closeSync,
  constants as fsConstants,
  fchmodSync,
  fstatSync,
  linkSync,
  openSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

import { getErrCode, isPlainObject } from '../domain/guards.ts';
import { toComparePath } from '../domain/path-policy.ts';
import {
  ensurePrivateDirSync,
  lstatIfPresentSync,
  makeTempSuffix,
  PRIVATE_FILE_MODE,
  readRegularBufferBoundedSync,
} from './atomic-fs.ts';

const LOCK_POLL_MIN_MS = 25;
const LOCK_POLL_JITTER_MS = 35;
const SHORT_LOCK_TIMEOUT_THRESHOLD_MS = 100;
const SHORT_LOCK_POLL_MIN_MS = 5;
const SHORT_LOCK_POLL_JITTER_MS = 7;
const STALE_LOCK_GRACE_MS = 150;
const CORRUPT_LOCK_GRACE_MS = 5000;
const MAX_RECLAIM_ATTEMPTS = 16;
const MAX_LOCK_BYTES = 16 * 1024;
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

const DEFAULT_LOCK_TIMEOUT_MS = 15_000;

export class FileLockTimeoutError extends Error {
  constructor(lockPath: string) {
    super(`Timed out waiting for lock ${lockPath}`);
    this.name = 'FileLockTimeoutError';
  }
}

interface AcquiredLock {
  readonly lockPath: string;
  readonly token: string;
  readonly dev: number;
  readonly ino: number;
}

interface StaleLockSnapshot {
  readonly dev: number;
  readonly ino: number;
  readonly raw: string;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return getErrCode(err) === 'EPERM';
  }
}

function openLockExclusiveFlags(): number {
  let flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
  if (process.platform !== 'win32' && typeof fsConstants.O_NOFOLLOW === 'number') {
    flags |= fsConstants.O_NOFOLLOW;
  }
  return flags;
}

function readBoundedLockText(lockPath: string): string | null {
  const buf = readRegularBufferBoundedSync(lockPath, MAX_LOCK_BYTES);
  return buf !== null ? buf.toString('utf8') : null;
}

function readStaleLockSnapshot(lockPath: string): StaleLockSnapshot | null {
  const st = lstatIfPresentSync(lockPath);
  if (st === null || st.isSymbolicLink() || !st.isFile()) return null;
  const ageMs = Date.now() - st.mtimeMs;
  if (ageMs < STALE_LOCK_GRACE_MS) return null;
  const raw = readBoundedLockText(lockPath);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed) && typeof parsed.pid === 'number') {
      return parsed.pid !== process.pid && !isPidAlive(parsed.pid) ? { dev: st.dev, ino: st.ino, raw } : null;
    }
  } catch {
    return ageMs >= CORRUPT_LOCK_GRACE_MS ? { dev: st.dev, ino: st.ino, raw } : null;
  }
  return ageMs >= CORRUPT_LOCK_GRACE_MS ? { dev: st.dev, ino: st.ino, raw } : null;
}

function cleanupStalePriorReclaims(reclaimPrefix: string, count: number): void {
  for (let prev = 0; prev < count; prev += 1) {
    const prevPath = `${reclaimPrefix}.${prev}`;
    if (readStaleLockSnapshot(prevPath) !== null) {
      try {
        unlinkSync(prevPath);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }
}

export function tryReclaimStaleLock(lockPath: string): boolean {
  const stale = readStaleLockSnapshot(lockPath);
  if (!stale) return false;
  const reclaimPrefix = `${lockPath}.reclaim.${stale.dev}.${stale.ino}`;
  const reclaimPayload = `${JSON.stringify({ pid: process.pid, startedAt: Date.now() })}\n`;
  const flags = openLockExclusiveFlags();

  let staleSlots = 0;
  for (let attempt = 0; attempt < MAX_RECLAIM_ATTEMPTS; attempt += 1) {
    const reclaimPath = `${reclaimPrefix}.${attempt}`;
    let fd: number | undefined;
    try {
      fd = openSync(reclaimPath, flags, PRIVATE_FILE_MODE);
    } catch (err) {
      if (getErrCode(err) !== 'EEXIST') return false;
      if (readStaleLockSnapshot(reclaimPath) !== null) {
        staleSlots += 1;
        continue;
      }
      return false;
    }

    try {
      writeFileSync(fd, reclaimPayload, 'utf8');
      closeSync(fd);
      fd = undefined;
      const current = readStaleLockSnapshot(lockPath);
      if (!current || current.dev !== stale.dev || current.ino !== stale.ino || current.raw !== stale.raw) {
        return false;
      }
      try {
        unlinkSync(lockPath);
      } catch (unlinkErr) {
        return getErrCode(unlinkErr) === 'ENOENT';
      }
      return true;
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close error.
        }
      }
      cleanupStalePriorReclaims(reclaimPrefix, attempt);
      try {
        unlinkSync(reclaimPath);
      } catch {
        // Ignore cleanup error.
      }
    }
  }

  if (staleSlots === MAX_RECLAIM_ATTEMPTS) {
    cleanupStalePriorReclaims(reclaimPrefix, MAX_RECLAIM_ATTEMPTS);
    return true;
  }
  return false;
}

function releaseLock(lock: AcquiredLock): void {
  try {
    const st = lstatIfPresentSync(lock.lockPath);
    if (st === null || st.isSymbolicLink() || !st.isFile() || st.dev !== lock.dev || st.ino !== lock.ino) {
      return;
    }
    const raw = readBoundedLockText(lock.lockPath);
    if (raw === null) return;
    const parsed: unknown = JSON.parse(raw);
    if (isPlainObject(parsed) && parsed.token === lock.token) {
      unlinkSync(lock.lockPath);
    }
  } catch {
    // Already removed or unreadable.
  }
}

function tryAcquireViaAtomicLink(lockPath: string, token: string, payload: string): AcquiredLock | null | 'fallback' {
  const stagingPath = `${lockPath}.tmp.${token}`;
  let fd: number | undefined;
  let stagedStat: Stats | undefined;
  try {
    fd = openSync(stagingPath, openLockExclusiveFlags(), PRIVATE_FILE_MODE);
    writeFileSync(fd, payload, 'utf8');
    if (process.platform !== 'win32') fchmodSync(fd, PRIVATE_FILE_MODE);
    stagedStat = fstatSync(fd);
    closeSync(fd);
    fd = undefined;

    linkSync(stagingPath, lockPath);
    const curStat = lstatIfPresentSync(lockPath);
    if (curStat === null || curStat.dev !== stagedStat.dev || curStat.ino !== stagedStat.ino) {
      return null;
    }
    return { lockPath, token, dev: curStat.dev, ino: curStat.ino };
  } catch (err) {
    const code = getErrCode(err);
    if (code === 'EEXIST') return null;
    if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'EMLINK') {
      return 'fallback';
    }
    throw err;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
    try {
      unlinkSync(stagingPath);
    } catch {
      // Ignore staging cleanup error.
    }
  }
}

function tryAcquireDirectExcl(lockPath: string, token: string, payload: string): AcquiredLock | null {
  let fd: number | undefined;
  let createdStat: Stats | undefined;
  try {
    fd = openSync(lockPath, openLockExclusiveFlags(), PRIVATE_FILE_MODE);
    createdStat = fstatSync(fd);
    writeFileSync(fd, payload, 'utf8');
    if (process.platform !== 'win32') fchmodSync(fd, PRIVATE_FILE_MODE);
    closeSync(fd);
    fd = undefined;
    const curStat = lstatIfPresentSync(lockPath);
    if (curStat === null || curStat.dev !== createdStat.dev || curStat.ino !== createdStat.ino) {
      return null;
    }
    return { lockPath, token, dev: curStat.dev, ino: curStat.ino };
  } catch (err) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
    if (createdStat !== undefined) {
      try {
        const curStat = lstatIfPresentSync(lockPath);
        if (curStat !== null && curStat.dev === createdStat.dev && curStat.ino === createdStat.ino) {
          unlinkSync(lockPath);
        }
      } catch {
        // Ignore cleanup error.
      }
      throw err;
    }
    if (getErrCode(err) !== 'EEXIST') throw err;
    return null;
  }
}

function tryAcquireOnce(lockPath: string, token: string, payload: string): AcquiredLock | null {
  if (process.platform !== 'win32') {
    const linked = tryAcquireViaAtomicLink(lockPath, token, payload);
    if (linked !== 'fallback') return linked;
  }
  return tryAcquireDirectExcl(lockPath, token, payload);
}

function acquireSingleLockSync(lockPath: string, deadline: number, timeoutMs: number): AcquiredLock {
  ensurePrivateDirSync(path.dirname(lockPath));
  const token = makeTempSuffix();
  const payload = `${JSON.stringify({ pid: process.pid, token, lockPath })}\n`;
  const shortPoll = timeoutMs <= SHORT_LOCK_TIMEOUT_THRESHOLD_MS;
  const pollMin = shortPoll ? SHORT_LOCK_POLL_MIN_MS : LOCK_POLL_MIN_MS;
  const pollJitter = shortPoll ? SHORT_LOCK_POLL_JITTER_MS : LOCK_POLL_JITTER_MS;

  while (true) {
    const acquired = tryAcquireOnce(lockPath, token, payload);
    if (acquired !== null) return acquired;
    if (Date.now() >= deadline) throw new FileLockTimeoutError(lockPath);
    if (tryReclaimStaleLock(lockPath)) continue;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new FileLockTimeoutError(lockPath);
    const delay = Math.min(remaining, pollMin + Math.floor(Math.random() * pollJitter));
    Atomics.wait(SLEEP_CELL, 0, 0, delay);
  }
}

function orderLockPaths(lockPaths: readonly string[]): string[] {
  const unique = new Map<string, string>();
  for (const raw of lockPaths) {
    const resolved = path.resolve(raw);
    const key = toComparePath(resolved, process.platform);
    if (!unique.has(key)) unique.set(key, resolved);
  }
  return [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
}

export function withFileLocksSync<T>(
  lockPaths: readonly string[],
  action: () => T,
  timeoutMs: number = DEFAULT_LOCK_TIMEOUT_MS,
): T {
  const ordered = orderLockPaths(lockPaths);
  const deadline = Date.now() + timeoutMs;
  const acquired: AcquiredLock[] = [];
  try {
    for (const lockPath of ordered) {
      acquired.push(acquireSingleLockSync(lockPath, deadline, timeoutMs));
    }
    return action();
  } finally {
    for (let i = acquired.length - 1; i >= 0; i -= 1) {
      const item = acquired[i];
      if (item) releaseLock(item);
    }
  }
}
