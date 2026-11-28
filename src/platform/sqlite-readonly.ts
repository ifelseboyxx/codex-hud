/* @host-contract
 * Sole node:sqlite gateway (AST-04; docs/host-contracts.md §3):
 * - Never opens host-directory SQLite databases with readOnly:true or ?mode=ro (empirically creates -shm/-wal).
 * - Uses ?immutable=1 strictly when zero -wal and zero -journal files exist; otherwise copies <db> plus active
 *   sidecars (-wal or DELETE-mode -journal) from verified descriptors into a 0o700 temp dir outside Codex Home.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import {
  copyRegularFileBoundedSync,
  lstatIfPresentSync,
  PRIVATE_DIR_MODE,
  PRIVATE_FILE_MODE,
  readFdRange,
} from './atomic-fs.ts';
import { assertNotInsideCodexHome } from './safe-path.ts';

const SQLITE_TIMEOUT_MS = 50;
const SNAPSHOT_COPY_MAX_ATTEMPTS = 4;
const SQLITE_HEADER_BYTES = 100;
const SIDECAR_HEADER_BYTES = 32;
const SIDECAR_TAIL_BYTES = 32;

export const DEFAULT_SQLITE_MAX_COPY_BYTES: number = 32 * 1024 * 1024;

export interface ReadonlyDbOptions {
  readonly maxAttempts?: number;
  readonly onAfterMainCopy?: (attempt: number) => void;
  readonly deadlineMs?: number;
  readonly nowMs?: () => number;
  readonly maxCopyBytes?: number;
  readonly tmpdir?: string;
  readonly codexHome?: string;
}

interface FileVersionSnapshot {
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  readonly headHex: string;
  readonly tailHex: string;
}

type SidecarProbe =
  | { readonly kind: 'missing' }
  | { readonly kind: 'ok'; readonly snap: FileVersionSnapshot }
  | { readonly kind: 'unreadable' };

interface DbSidecarSnapshot {
  readonly db: SidecarProbe;
  readonly wal: SidecarProbe;
  readonly journal: SidecarProbe;
}

const requireModule = createRequire(import.meta.url);
let cachedSqlite: typeof import('node:sqlite') | null | undefined;

function getSqliteModule(): typeof import('node:sqlite') | null {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    cachedSqlite = requireModule('node:sqlite') as typeof import('node:sqlite');
  } catch {
    cachedSqlite = null;
  }
  return cachedSqlite;
}

function closeDbQuietly(db: DatabaseSync | null): void {
  if (db === null) return;
  try {
    db.close();
  } catch {
    // Ignore close error on failed probe.
  }
}

function setPosixModeQuietly(targetPath: string, mode: number): void {
  if (process.platform === 'win32') return;
  try {
    chmodSync(targetPath, mode);
  } catch {
    // Best-effort permission normalization.
  }
}

function probeFileVersion(filePath: string, headBytes: number, tailBytes: number): SidecarProbe {
  let lst: ReturnType<typeof lstatSync> | null;
  try {
    lst = lstatIfPresentSync(filePath) === null ? null : lstatSync(filePath, { bigint: true });
  } catch {
    return { kind: 'unreadable' };
  }
  if (lst === null) return { kind: 'missing' };
  if (lst.isSymbolicLink() || !lst.isFile()) return { kind: 'unreadable' };

  let flags = fsConstants.O_RDONLY;
  if (process.platform !== 'win32') {
    if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW;
    if (typeof fsConstants.O_NONBLOCK === 'number') flags |= fsConstants.O_NONBLOCK;
  }
  let fd: number;
  try {
    fd = openSync(filePath, flags);
  } catch {
    return { kind: 'unreadable' };
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.ino !== lst.ino) return { kind: 'unreadable' };
    const sizeNum = Number(st.size);
    const headHex = readFdRange(fd, 0, Math.min(sizeNum, headBytes)).toString('hex');
    let tailHex = '';
    if (tailBytes > 0 && sizeNum > 0) {
      const tailLen = Math.min(sizeNum, tailBytes);
      tailHex = readFdRange(fd, Math.max(0, sizeNum - tailLen), tailLen).toString('hex');
    }
    return {
      kind: 'ok',
      snap: { ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, headHex, tailHex },
    };
  } catch {
    return { kind: 'unreadable' };
  } finally {
    closeSync(fd);
  }
}

function captureDbSidecars(dbPath: string): DbSidecarSnapshot {
  return {
    db: probeFileVersion(dbPath, SQLITE_HEADER_BYTES, 0),
    wal: probeFileVersion(`${dbPath}-wal`, SIDECAR_HEADER_BYTES, SIDECAR_TAIL_BYTES),
    journal: probeFileVersion(`${dbPath}-journal`, SIDECAR_HEADER_BYTES, SIDECAR_TAIL_BYTES),
  };
}

function isSidecarProbeEqual(a: SidecarProbe, b: SidecarProbe): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== 'ok' || b.kind !== 'ok') return true;
  return (
    a.snap.ino === b.snap.ino &&
    a.snap.size === b.snap.size &&
    a.snap.mtimeNs === b.snap.mtimeNs &&
    a.snap.ctimeNs === b.snap.ctimeNs &&
    a.snap.headHex === b.snap.headHex &&
    a.snap.tailHex === b.snap.tailHex
  );
}

function isSidecarSnapshotEqual(a: DbSidecarSnapshot, b: DbSidecarSnapshot): boolean {
  return (
    isSidecarProbeEqual(a.db, b.db) && isSidecarProbeEqual(a.wal, b.wal) && isSidecarProbeEqual(a.journal, b.journal)
  );
}

function isRegularNonSymlinkFile(filePath: string): boolean {
  try {
    const st = lstatIfPresentSync(filePath);
    return st !== null && !st.isSymbolicLink() && st.isFile();
  } catch {
    return false;
  }
}

function hasUnsafeSqliteSidecar(dbPath: string): boolean {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      const st = lstatIfPresentSync(`${dbPath}${suffix}`);
      if (st !== null && (st.isSymbolicLink() || !st.isFile())) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function hasActiveSidecarFile(dbPath: string): boolean {
  for (const suffix of ['-wal', '-journal']) {
    try {
      const st = lstatIfPresentSync(`${dbPath}${suffix}`);
      if (st !== null && !st.isSymbolicLink() && st.isFile() && st.size > 0) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function isDeadlineExceeded(options?: ReadonlyDbOptions): boolean {
  if (options?.deadlineMs === undefined) return false;
  return (options.nowMs ?? Date.now)() >= options.deadlineMs;
}

function isSafeTempBase(tmpBase: string, dbPath: string, codexHome?: string): boolean {
  try {
    assertNotInsideCodexHome(tmpBase, path.dirname(dbPath));
    if (codexHome !== undefined) assertNotInsideCodexHome(tmpBase, codexHome);
    return true;
  } catch {
    return false;
  }
}

export function readSqliteVersionTag(dbPath: string): string {
  if (!isRegularNonSymlinkFile(dbPath) || hasUnsafeSqliteSidecar(dbPath)) return '';
  const snap = captureDbSidecars(dbPath);
  if (snap.db.kind !== 'ok' || snap.wal.kind === 'unreadable' || snap.journal.kind === 'unreadable') return '';
  const fmt = (p: SidecarProbe): string =>
    p.kind !== 'ok'
      ? p.kind
      : `${p.snap.ino}:${p.snap.size}:${p.snap.mtimeNs}:${p.snap.ctimeNs}:${p.snap.headHex}:${p.snap.tailHex}`;
  return createHash('sha256')
    .update(`${fmt(snap.db)}|${fmt(snap.wal)}|${fmt(snap.journal)}`)
    .digest('hex')
    .slice(0, 24);
}

function openImmutableDb(dbPath: string): DatabaseSync | null {
  const sqlite = getSqliteModule();
  if (sqlite === null) return null;
  const uri = `${pathToFileURL(dbPath).href}?immutable=1`;
  let db: DatabaseSync | null = null;
  try {
    db = new sqlite.DatabaseSync(uri, { readOnly: true, timeout: SQLITE_TIMEOUT_MS });
    db.prepare('PRAGMA schema_version').get();
    return db;
  } catch {
    closeDbQuietly(db);
    return null;
  }
}

function copyCheckedSidecar(srcPath: string, dstPath: string, probe: SidecarProbe, maxBytes: number): boolean {
  if (probe.kind === 'missing') return true;
  if (probe.kind !== 'ok') return false;
  if (probe.snap.size === 0n) return true;
  const copied = copyRegularFileBoundedSync(srcPath, dstPath, maxBytes, PRIVATE_FILE_MODE);
  return copied !== null && copied.size === probe.snap.size && copied.ino === probe.snap.ino;
}

function readViaTempSnapshot<T>(
  dbPath: string,
  reader: (db: DatabaseSync) => T,
  options?: ReadonlyDbOptions,
): { readonly status: 'ok'; readonly value: T } | { readonly status: 'no-sidecar' } | { readonly status: 'failed' } {
  const sqlite = getSqliteModule();
  if (sqlite === null) return { status: 'failed' };
  const maxAttempts = Math.max(1, options?.maxAttempts ?? SNAPSHOT_COPY_MAX_ATTEMPTS);
  const maxCopyBytes = options?.maxCopyBytes ?? DEFAULT_SQLITE_MAX_COPY_BYTES;
  const tmpBase = options?.tmpdir ?? os.tmpdir();
  if (!isSafeTempBase(tmpBase, dbPath, options?.codexHome)) return { status: 'failed' };

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (isDeadlineExceeded(options) || hasUnsafeSqliteSidecar(dbPath)) return { status: 'failed' };
    const before = captureDbSidecars(dbPath);
    if (before.db.kind !== 'ok' || before.wal.kind === 'unreadable' || before.journal.kind === 'unreadable') {
      return { status: 'failed' };
    }
    const walBytes = before.wal.kind === 'ok' ? before.wal.snap.size : 0n;
    const journalBytes = before.journal.kind === 'ok' ? before.journal.snap.size : 0n;
    if (walBytes === 0n && journalBytes === 0n) return { status: 'no-sidecar' };

    const totalSize = before.db.snap.size + walBytes + journalBytes;
    if (totalSize > BigInt(maxCopyBytes)) return { status: 'failed' };

    let tmpDir = '';
    let db: DatabaseSync | null = null;
    try {
      tmpDir = mkdtempSync(path.join(tmpBase, 'codex-hud-rodb-'));
      setPosixModeQuietly(tmpDir, PRIVATE_DIR_MODE);
      const tmpDbPath = path.join(tmpDir, 'snapshot.db');
      const mainCopy = copyRegularFileBoundedSync(dbPath, tmpDbPath, maxCopyBytes, PRIVATE_FILE_MODE);
      if (mainCopy === null || mainCopy.size !== before.db.snap.size || mainCopy.ino !== before.db.snap.ino) continue;

      options?.onAfterMainCopy?.(attempt);
      if (isDeadlineExceeded(options)) return { status: 'failed' };

      const remForWal = Math.max(0, maxCopyBytes - Number(mainCopy.size));
      if (!copyCheckedSidecar(`${dbPath}-wal`, `${tmpDbPath}-wal`, before.wal, remForWal)) continue;
      const remForJournal = Math.max(0, remForWal - Number(walBytes));
      if (!copyCheckedSidecar(`${dbPath}-journal`, `${tmpDbPath}-journal`, before.journal, remForJournal)) continue;

      const after = captureDbSidecars(dbPath);
      if (!isSidecarSnapshotEqual(before, after) || isDeadlineExceeded(options)) continue;

      db = new sqlite.DatabaseSync(tmpDbPath, { timeout: SQLITE_TIMEOUT_MS });
      db.prepare('PRAGMA schema_version').get();
      return { status: 'ok', value: reader(db) };
    } catch {
      // Retry if writer checkpointed or rotated sidecar mid-copy.
    } finally {
      closeDbQuietly(db);
      if (tmpDir.length > 0) {
        try {
          rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Ignore temp cleanup failure.
        }
      }
    }
  }
  return { status: 'failed' };
}

export function withReadonlyDb<T>(
  dbPath: string,
  reader: (db: DatabaseSync) => T,
  options?: ReadonlyDbOptions,
): T | null {
  if (isDeadlineExceeded(options)) return null;
  if (!isSafeTempBase(options?.tmpdir ?? os.tmpdir(), dbPath, options?.codexHome)) return null;
  if (!isRegularNonSymlinkFile(dbPath) || hasUnsafeSqliteSidecar(dbPath)) return null;
  const maxCopyBytes = options?.maxCopyBytes ?? DEFAULT_SQLITE_MAX_COPY_BYTES;
  const dbStat = lstatIfPresentSync(dbPath);
  if (dbStat === null || dbStat.size > maxCopyBytes) return null;

  if (hasActiveSidecarFile(dbPath)) {
    const snap = readViaTempSnapshot(dbPath, reader, options);
    if (snap.status === 'ok') return snap.value;
    if (snap.status === 'failed') return null;
  }

  if (isDeadlineExceeded(options) || hasUnsafeSqliteSidecar(dbPath) || hasActiveSidecarFile(dbPath)) return null;
  const db = openImmutableDb(dbPath);
  if (db === null) return null;
  try {
    return reader(db);
  } catch {
    return null;
  } finally {
    closeDbQuietly(db);
  }
}
