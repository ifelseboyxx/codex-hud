import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';

import { toComparePath } from '../domain/path-policy.ts';
import {
  captureEntrySnapshotSync,
  type EntrySnapshotSync,
  PRIVATE_FILE_MODE,
  restoreOwnedEntrySnapshotSync,
  serializeJsonBuffer,
  writeBufferAtomicSync,
} from './atomic-fs.ts';
import { realpathExistingPrefixSync } from './safe-path.ts';

export type PlannedFileOp =
  | {
      readonly kind: 'write-json';
      readonly filePath: string;
      readonly payload: unknown;
      readonly mode?: number;
      readonly expectedBaseSha256?: string | null;
    }
  | {
      readonly kind: 'write-buffer';
      readonly filePath: string;
      readonly content: Buffer;
      readonly mode?: number;
      readonly expectedBaseSha256?: string | null;
    }
  | { readonly kind: 'delete'; readonly filePath: string; readonly expectedBaseSha256?: string | null };

export interface FileTransactionOptions {
  readonly onBeforeOp?: (index: number, op: PlannedFileOp) => void;
  readonly onAfterOp?: (index: number, op: PlannedFileOp) => void;
}

interface CommittedOpRecord {
  readonly snap: EntrySnapshotSync;
  readonly expectedWritten: Buffer | null;
}

function hashEntrySnapshot(snap: EntrySnapshotSync): string | null {
  if (snap.kind === 'missing') return null;
  if (snap.kind === 'file') return createHash('sha256').update(snap.content).digest('hex');
  return `symlink:${snap.linkTarget}`;
}

function rollbackCommittedOps(committed: readonly CommittedOpRecord[]): string[] {
  const rollbackErrors: string[] = [];
  for (let i = committed.length - 1; i >= 0; i -= 1) {
    const rec = committed[i];
    if (!rec) continue;
    try {
      restoreOwnedEntrySnapshotSync(rec.snap, rec.expectedWritten);
    } catch (rbErr) {
      rollbackErrors.push(`${rec.snap.filePath}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
    }
  }
  return rollbackErrors;
}

function preflightPlannedOps(planned: readonly PlannedFileOp[]): EntrySnapshotSync[] {
  const seen = new Set<string>();
  const snapshots: EntrySnapshotSync[] = [];
  for (const op of planned) {
    const canonicalKey = toComparePath(realpathExistingPrefixSync(op.filePath), process.platform);
    if (seen.has(canonicalKey)) {
      throw new Error(`Duplicate target path in file transaction: ${op.filePath}`);
    }
    seen.add(canonicalKey);
    const snap = captureEntrySnapshotSync(op.filePath);
    if (op.expectedBaseSha256 !== undefined) {
      const actualHash = hashEntrySnapshot(snap);
      if (actualHash !== op.expectedBaseSha256) {
        throw new Error(`Concurrent modification detected before writing ${op.filePath}`);
      }
    }
    snapshots.push(snap);
  }
  return snapshots;
}

export function runFileTransaction(planned: readonly PlannedFileOp[], options: FileTransactionOptions = {}): string[] {
  const snapshots = preflightPlannedOps(planned);
  const written: string[] = [];
  const committed: CommittedOpRecord[] = [];
  try {
    for (let i = 0; i < planned.length; i += 1) {
      const op = planned[i];
      const snap = snapshots[i];
      if (!op || !snap) continue;
      options.onBeforeOp?.(i, op);
      if (op.expectedBaseSha256 !== undefined) {
        const latestHash = hashEntrySnapshot(captureEntrySnapshotSync(op.filePath));
        if (latestHash !== op.expectedBaseSha256) {
          throw new Error(`Concurrent modification detected during transaction on ${op.filePath}`);
        }
      }
      if (op.kind === 'write-json' || op.kind === 'write-buffer') {
        const content = op.kind === 'write-json' ? serializeJsonBuffer(op.payload) : op.content;
        writeBufferAtomicSync(op.filePath, content, op.mode ?? PRIVATE_FILE_MODE);
        committed.push({ snap, expectedWritten: content });
        written.push(op.filePath);
      } else {
        rmSync(op.filePath, { force: true });
        committed.push({ snap, expectedWritten: null });
      }
      options.onAfterOp?.(i, op);
    }
  } catch (err) {
    const rollbackErrors = rollbackCommittedOps(committed);
    if (rollbackErrors.length > 0) {
      const primary = err instanceof Error ? err.message : String(err);
      throw new Error(`${primary} (rollback failed: ${rollbackErrors.join('; ')})`);
    }
    throw err;
  }
  return written;
}
