import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';

import { getErrCode, isPlainObject } from '../domain/guards.ts';
import { assertInsideHudRoot, assertNotInsideCodexHome } from './safe-path.ts';

export const PRIVATE_DIR_MODE: number = 0o700;
export const PRIVATE_FILE_MODE: number = 0o600;
export const POSIX_MODE_MASK: number = 0o777;
export const DEFAULT_MAX_REGULAR_JSON_BYTES: number = 512 * 1024;

const TEMP_SUFFIX_RANDOM_BYTES = 8;
const STREAM_CHUNK_BYTES = 65_536;
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export type EntrySnapshotSync =
  | { readonly filePath: string; readonly kind: 'missing' }
  | { readonly filePath: string; readonly kind: 'symlink'; readonly linkTarget: string }
  | { readonly filePath: string; readonly kind: 'file'; readonly content: Buffer; readonly mode?: number };

export interface OpenRegularFileHandle {
  readonly fd: number;
  readonly stat: Stats;
}

export interface ReadRegularOptions {
  readonly requirePrivateMode?: boolean;
  readonly maxBytes?: number;
  readonly platform?: NodeJS.Platform;
}

export interface HudWriteBoundary {
  readonly codexHome: string;
  readonly hudRoot: string;
  readonly platform?: NodeJS.Platform;
  readonly maxBytes?: number;
}

export function decodeStrictUtf8(buf: Uint8Array): string {
  return STRICT_UTF8_DECODER.decode(buf);
}

export function makeTempSuffix(pid: number = process.pid, nowMs: number = Date.now()): string {
  return `${pid}.${nowMs}.${randomBytes(TEMP_SUFFIX_RANDOM_BYTES).toString('hex')}`;
}

export function serializeJsonBuffer(payload: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

export function lstatIfPresentSync(filePath: string): Stats | null {
  try {
    return lstatSync(filePath);
  } catch (err) {
    const code = getErrCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw err;
  }
}

function hasDanglingSymlinkInChainSync(filePath: string): boolean {
  let cur = path.resolve(filePath);
  while (true) {
    try {
      if (lstatSync(cur).isSymbolicLink() && !existsSync(cur)) return true;
    } catch (err) {
      const code = getErrCode(err);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

function hasExcessivePosixMode(st: Stats, platform: NodeJS.Platform): boolean {
  return platform !== 'win32' && (st.mode & 0o077) !== 0;
}

export function readFdRange(fd: number, startOffset: number, length: number): Buffer {
  const safeLen = Math.max(0, length);
  if (safeLen === 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(safeLen);
  let readPos = 0;
  while (readPos < safeLen) {
    const bytesRead = readSync(fd, buf, readPos, safeLen - readPos, startOffset + readPos);
    if (bytesRead <= 0) break;
    readPos += bytesRead;
  }
  return readPos < safeLen ? buf.subarray(0, readPos) : buf;
}

function openRegularReadonlyFd(filePath: string, options: ReadRegularOptions = {}): OpenRegularFileHandle | null {
  const platform = options.platform ?? process.platform;
  const requirePrivate = options.requirePrivateMode === true;
  let preStat: Stats | null;
  try {
    preStat = lstatIfPresentSync(filePath);
  } catch {
    return null;
  }
  if (preStat === null || preStat.isSymbolicLink() || !preStat.isFile()) return null;
  if (options.maxBytes !== undefined && preStat.size > options.maxBytes) return null;
  if (requirePrivate && hasExcessivePosixMode(preStat, platform)) return null;

  let flags = fsConstants.O_RDONLY;
  if (platform !== 'win32') {
    if (typeof fsConstants.O_NOFOLLOW === 'number') flags |= fsConstants.O_NOFOLLOW;
    if (typeof fsConstants.O_NONBLOCK === 'number') flags |= fsConstants.O_NONBLOCK;
  }

  let fd: number | undefined;
  try {
    fd = openSync(filePath, flags);
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile() || fdStat.dev !== preStat.dev || fdStat.ino !== preStat.ino) {
      closeSync(fd);
      return null;
    }
    if (options.maxBytes !== undefined && fdStat.size > options.maxBytes) {
      closeSync(fd);
      return null;
    }
    if (requirePrivate && hasExcessivePosixMode(fdStat, platform)) {
      closeSync(fd);
      return null;
    }
    return { fd, stat: fdStat };
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error on failed open.
      }
    }
    return null;
  }
}

export function readRegularBufferBoundedSync(
  filePath: string,
  maxBytes: number = DEFAULT_MAX_REGULAR_JSON_BYTES,
  options: Omit<ReadRegularOptions, 'maxBytes'> = {},
): Buffer | null {
  const handle = openRegularReadonlyFd(filePath, { ...options, maxBytes });
  if (handle === null) return null;
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    const chunkBuf = Buffer.allocUnsafe(Math.min(Math.max(handle.stat.size + 1, 1024), STREAM_CHUNK_BYTES));
    while (true) {
      const n = readSync(handle.fd, chunkBuf, 0, chunkBuf.length, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) return null;
      chunks.push(Buffer.from(chunkBuf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  } finally {
    try {
      closeSync(handle.fd);
    } catch {
      // Ignore close error.
    }
  }
}

export function readRegularFileRangeSync(
  filePath: string,
  startOffset: number,
  length: number,
  options: Omit<ReadRegularOptions, 'maxBytes'> = {},
): { readonly buffer: Buffer; readonly stat: Stats } | null {
  const handle = openRegularReadonlyFd(filePath, options);
  if (handle === null) return null;
  try {
    const buffer = readFdRange(handle.fd, Math.max(0, startOffset), Math.max(0, length));
    return { buffer, stat: handle.stat };
  } catch {
    return null;
  } finally {
    try {
      closeSync(handle.fd);
    } catch {
      // Ignore close error.
    }
  }
}

export function readRegularJsonBoundedSync(
  filePath: string,
  maxBytes: number = DEFAULT_MAX_REGULAR_JSON_BYTES,
  options: Omit<ReadRegularOptions, 'maxBytes'> = {},
): Record<string, unknown> | null {
  const buf = readRegularBufferBoundedSync(filePath, maxBytes, options);
  if (buf === null) return null;
  try {
    const parsed: unknown = JSON.parse(decodeStrictUtf8(buf));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface JsonObjectWithHash {
  readonly raw: Record<string, unknown>;
  readonly sha256: string;
}

export function readJsonObjectWithHashSync(
  filePath: string,
  strict: boolean = true,
  maxBytes: number = DEFAULT_MAX_REGULAR_JSON_BYTES,
): JsonObjectWithHash | null {
  const preStat = lstatIfPresentSync(filePath);
  if (preStat === null) {
    if (hasDanglingSymlinkInChainSync(filePath)) {
      if (!strict) return null;
      throw new Error(`Failed to read ${filePath}: dangling symbolic link`);
    }
    return null;
  }
  if (preStat.isSymbolicLink() || !preStat.isFile()) {
    if (!strict) return null;
    throw new Error(`Refusing non-regular file ${filePath}`);
  }
  if (preStat.size > maxBytes) {
    if (!strict) return null;
    throw new Error(`File exceeds maximum size (${maxBytes} bytes): ${filePath}`);
  }
  const buf = readRegularBufferBoundedSync(filePath, maxBytes);
  if (buf === null) {
    if (!strict) return null;
    throw new Error(`Failed to read regular file ${filePath}`);
  }
  let decoded: string;
  try {
    decoded = decodeStrictUtf8(buf);
  } catch (err) {
    if (!strict) return null;
    throw new Error(`Invalid UTF-8 in ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoded);
  } catch {
    if (!strict) return null;
    throw new Error(`Invalid JSON syntax in ${filePath}`);
  }
  if (!isPlainObject(parsed)) {
    if (!strict) return null;
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return {
    raw: parsed,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

export function ensurePrivateDirSync(dirPath: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(dirPath, { recursive: true, mode: PRIVATE_DIR_MODE });
  if (platform !== 'win32') {
    try {
      const st = lstatSync(dirPath);
      if (st.isDirectory() && (st.mode & POSIX_MODE_MASK) !== PRIVATE_DIR_MODE) {
        chmodSync(dirPath, PRIVATE_DIR_MODE);
      }
    } catch {
      // Best-effort permission tightening.
    }
  }
}

function writeTempAtomicSync(
  filePath: string,
  writer: (tmpPath: string, markCreated: () => void) => void,
  tempSuffix: string = makeTempSuffix(),
  privateParentDir: boolean = false,
): void {
  const parentDir = path.dirname(filePath);
  if (privateParentDir) {
    ensurePrivateDirSync(parentDir);
  } else {
    mkdirSync(parentDir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp.${tempSuffix}`;
  let created = false;
  const markCreated = (): void => {
    created = true;
  };
  try {
    writer(tmpPath, markCreated);
    renameSync(tmpPath, filePath);
  } catch (err) {
    if (created) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Preserve primary error.
      }
    }
    throw err;
  }
}

export function writeBufferAtomicSync(
  filePath: string,
  content: Buffer | string,
  mode?: number,
  tempSuffix?: string,
  privateParentDir: boolean = false,
): void {
  writeTempAtomicSync(
    filePath,
    (tmpPath, markCreated) => {
      let flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
      if (process.platform !== 'win32' && typeof fsConstants.O_NOFOLLOW === 'number') {
        flags |= fsConstants.O_NOFOLLOW;
      }
      let fd: number | undefined;
      try {
        fd = openSync(tmpPath, flags, mode ?? 0o666);
        markCreated();
        writeFileSync(fd, content);
        if (mode !== undefined && process.platform !== 'win32') {
          fchmodSync(fd, mode);
        }
      } finally {
        if (fd !== undefined) {
          try {
            closeSync(fd);
          } catch {
            // Preserve primary error.
          }
        }
      }
    },
    tempSuffix,
    privateParentDir,
  );
}

export function writeHudCacheFile(filePath: string, content: Buffer | string, boundary: HudWriteBoundary): boolean {
  const platform = boundary.platform ?? process.platform;
  assertNotInsideCodexHome(filePath, boundary.codexHome, platform);
  assertInsideHudRoot(filePath, boundary.hudRoot, platform);
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const limit = boundary.maxBytes ?? DEFAULT_MAX_REGULAR_JSON_BYTES;
  if (buf.byteLength > limit) return false;
  writeBufferAtomicSync(filePath, buf, PRIVATE_FILE_MODE, undefined, true);
  return true;
}

export function removeHudCacheFile(filePath: string, boundary: Omit<HudWriteBoundary, 'maxBytes'>): boolean {
  const platform = boundary.platform ?? process.platform;
  assertNotInsideCodexHome(filePath, boundary.codexHome, platform);
  assertInsideHudRoot(filePath, boundary.hudRoot, platform);
  const st = lstatIfPresentSync(filePath);
  if (st === null || st.isSymbolicLink() || !st.isFile()) return false;
  rmSync(filePath, { force: true });
  return true;
}

export function copyRegularFileBoundedSync(
  srcPath: string,
  dstPath: string,
  maxBytes: number,
  mode: number = PRIVATE_FILE_MODE,
): { readonly size: bigint; readonly ino: bigint } | null {
  const handle = openRegularReadonlyFd(srcPath, { maxBytes });
  if (handle === null) return null;
  let dstFd: number | undefined;
  let created = false;
  try {
    const bigStat = fstatSync(handle.fd, { bigint: true });
    let flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL;
    if (process.platform !== 'win32' && typeof fsConstants.O_NOFOLLOW === 'number') {
      flags |= fsConstants.O_NOFOLLOW;
    }
    dstFd = openSync(dstPath, flags, mode);
    created = true;
    const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    let total = 0;
    while (true) {
      const n = readSync(handle.fd, chunk, 0, chunk.length, null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) {
        closeSync(dstFd);
        dstFd = undefined;
        rmSync(dstPath, { force: true });
        return null;
      }
      writeFileSync(dstFd, chunk.subarray(0, n));
    }
    if (process.platform !== 'win32') fchmodSync(dstFd, mode);
    closeSync(dstFd);
    dstFd = undefined;
    return { size: BigInt(total), ino: bigStat.ino };
  } catch {
    if (dstFd !== undefined) {
      try {
        closeSync(dstFd);
      } catch {
        // Ignore close failure.
      }
    }
    if (created) {
      try {
        rmSync(dstPath, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
    return null;
  } finally {
    try {
      closeSync(handle.fd);
    } catch {
      // Ignore close failure.
    }
  }
}

export function captureEntrySnapshotSync(filePath: string): EntrySnapshotSync {
  const st = lstatIfPresentSync(filePath);
  if (st === null) return { filePath, kind: 'missing' };
  if (st.isSymbolicLink()) return { filePath, kind: 'symlink', linkTarget: readlinkSync(filePath) };
  if (st.isFile()) {
    const content = readRegularBufferBoundedSync(filePath, DEFAULT_MAX_REGULAR_JSON_BYTES * 8);
    if (content === null) throw new Error(`Failed to capture regular file snapshot: ${filePath}`);
    return { filePath, kind: 'file', content, mode: st.mode & POSIX_MODE_MASK };
  }
  throw new Error(`Refusing to overwrite or remove non-file entry: ${filePath}`);
}

function restoreEntrySnapshotSync(snap: EntrySnapshotSync | null): void {
  if (!snap) return;
  if (snap.kind === 'missing') {
    if (lstatIfPresentSync(snap.filePath) !== null) rmSync(snap.filePath, { force: true });
    return;
  }
  if (snap.kind === 'symlink') {
    const cur = lstatIfPresentSync(snap.filePath);
    if (cur?.isSymbolicLink() && readlinkSync(snap.filePath) === snap.linkTarget) return;
    writeTempAtomicSync(snap.filePath, (tmpPath, markCreated) => {
      symlinkSync(snap.linkTarget, tmpPath);
      markCreated();
    });
    return;
  }
  const cur = lstatIfPresentSync(snap.filePath);
  if (cur?.isFile() && readFileSync(snap.filePath).equals(snap.content)) {
    if (snap.mode !== undefined && process.platform !== 'win32' && (cur.mode & POSIX_MODE_MASK) !== snap.mode) {
      chmodSync(snap.filePath, snap.mode);
    }
    return;
  }
  writeBufferAtomicSync(snap.filePath, snap.content, snap.mode);
}

export function restoreOwnedEntrySnapshotSync(snap: EntrySnapshotSync | null, expectedWritten: Buffer | null): void {
  if (!snap) return;
  const cur = lstatIfPresentSync(snap.filePath);
  if (expectedWritten !== null) {
    if (!cur?.isFile() || !readFileSync(snap.filePath).equals(expectedWritten)) return;
  } else if (cur !== null) {
    return;
  }
  restoreEntrySnapshotSync(snap);
}
