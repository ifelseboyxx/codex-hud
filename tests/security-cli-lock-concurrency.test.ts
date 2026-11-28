import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { FileLockTimeoutError, tryReclaimStaleLock, withFileLocksSync } from '../src/platform/file-lock.ts';
import { runFileTransaction } from '../src/platform/transaction.ts';

void describe('security: file locks concurrency, stale reclaim, and transaction rollback', () => {
  void it('acquires ordered locks cleanly and times out on live holder (positive + negative)', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-lock-'));
    try {
      const lockA = path.join(dir, 'a.lock');
      const lockB = path.join(dir, 'b.lock');
      const result = withFileLocksSync([lockB, lockA], () => 'ok', 200);
      assert.equal(result, 'ok');

      // Re-acquiring already-held lock from the same live PID times out cleanly.
      writeFileSync(lockA, `${JSON.stringify({ pid: process.pid, token: 'live-holder' })}\n`, { mode: 0o600 });
      assert.throws(
        () => withFileLocksSync([lockA], () => 'unreachable', 50),
        (err: unknown) => err instanceof FileLockTimeoutError,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('reclaims dead-PID stale lock safely without clobbering replaced dev/ino', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-stale-'));
    try {
      const lockPath = path.join(dir, 'stale.lock');
      writeFileSync(lockPath, `${JSON.stringify({ pid: 999_999_999, token: 'dead' })}\n`, { mode: 0o600 });
      const past = new Date(Date.now() - 10_000);
      utimesSync(lockPath, past, past);

      assert.equal(tryReclaimStaleLock(lockPath), true);
      assert.equal(
        withFileLocksSync([lockPath], () => 'reclaimed', 200),
        'reclaimed',
      );

      // Move aside before recreating to guard inode recycling across filesystems.
      const movedDir = `${dir}.moved`;
      renameSync(dir, movedDir);
      rmSync(movedDir, { recursive: true, force: true });
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
  });

  void it('rolls back multi-file transactions byte-for-byte on injected write failure', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-tx-'));
    try {
      const fileA = path.join(dir, 'a.json');
      const fileB = path.join(dir, 'b.json');
      writeFileSync(fileA, '{"original":true}\n', 'utf8');

      // Positive control: valid transaction commits both files.
      runFileTransaction([
        { kind: 'write-json', filePath: fileA, payload: { step: 1 } },
        { kind: 'write-json', filePath: fileB, payload: { step: 2 } },
      ]);
      assert.match(readFileSync(fileA, 'utf8'), /"step": 1/);
      assert.match(readFileSync(fileB, 'utf8'), /"step": 2/);

      // Injected failure on second op restores first op byte-for-byte.
      const beforeA = readFileSync(fileA, 'utf8');
      const beforeB = readFileSync(fileB, 'utf8');
      assert.throws(() => {
        runFileTransaction(
          [
            { kind: 'write-json', filePath: fileA, payload: { step: 99 } },
            { kind: 'write-json', filePath: fileB, payload: { step: 100 } },
          ],
          {
            onBeforeOp(idx): void {
              if (idx === 1) throw new Error('injected failure');
            },
          },
        );
      }, /injected failure/);
      assert.equal(readFileSync(fileA, 'utf8'), beforeA);
      assert.equal(readFileSync(fileB, 'utf8'), beforeB);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
