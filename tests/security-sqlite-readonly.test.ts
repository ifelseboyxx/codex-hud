import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readSqliteVersionTag, withReadonlyDb } from '../src/platform/sqlite-readonly.ts';

const requireModule = createRequire(import.meta.url);
const sqliteMod = requireModule('node:sqlite') as typeof import('node:sqlite');

function snapshotDirectoryTree(dir: string): string {
  const entries = readdirSync(dir).sort();
  const h = createHash('sha256');
  for (const name of entries) {
    h.update(name);
    h.update('\0');
    h.update(readFileSync(path.join(dir, name)));
    h.update('\0');
  }
  return `${entries.join(',')}|${h.digest('hex')}`;
}

void describe('security: sqlite-readonly zero-mutation and guard rails', () => {
  void it('reads uncheckpointed WAL rows and cleanly closed WAL DB with zero host-dir mutation', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-sql-wal-'));
    try {
      const dbPath = path.join(dir, 'state_5.sqlite');
      const writer = new sqliteMod.DatabaseSync(dbPath);
      writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (k TEXT); INSERT INTO t VALUES ('ckpt');");
      writer.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      writer.exec("INSERT INTO t VALUES ('in_wal');");

      const beforeActive = snapshotDirectoryTree(dir);
      const activeRows = withReadonlyDb(dbPath, (db) => {
        const rows = db.prepare('SELECT k FROM t ORDER BY k').all() as Array<{ k: string }>;
        return rows.map((r) => r.k);
      });
      const afterActive = snapshotDirectoryTree(dir);
      assert.deepEqual(activeRows, ['ckpt', 'in_wal']);
      assert.equal(afterActive, beforeActive);
      assert.ok(readSqliteVersionTag(dbPath).length > 0);

      writer.close();
      const beforeClosed = snapshotDirectoryTree(dir);
      const closedRows = withReadonlyDb(dbPath, (db) => {
        const rows = db.prepare('SELECT k FROM t ORDER BY k').all() as Array<{ k: string }>;
        return rows.map((r) => r.k);
      });
      const afterClosed = snapshotDirectoryTree(dir);
      assert.deepEqual(closedRows, ['ckpt', 'in_wal']);
      assert.equal(afterClosed, beforeClosed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('handles DELETE journal mode with zero host mutation and rejects symlinks or oversized DBs', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-sql-del-'));
    try {
      const dbPath = path.join(dir, 'state_6.sqlite');
      const writer = new sqliteMod.DatabaseSync(dbPath);
      writer.exec("PRAGMA journal_mode=DELETE; CREATE TABLE t (k TEXT); INSERT INTO t VALUES ('baseline');");
      writer.close();

      // Positive control: baseline DELETE-mode DB reads cleanly with zero host dir changes.
      const before = snapshotDirectoryTree(dir);
      const okRows = withReadonlyDb(dbPath, (db) => {
        const rows = db.prepare('SELECT k FROM t').all() as Array<{ k: string }>;
        return rows.map((r) => r.k);
      });
      assert.deepEqual(okRows, ['baseline']);
      assert.equal(snapshotDirectoryTree(dir), before);

      // Oversized cap rejects without opening or mutating.
      assert.equal(
        withReadonlyDb(dbPath, () => 'should-not-run', { maxCopyBytes: 16 }),
        null,
      );

      // Symlinked DB or symlinked -journal sidecar is rejected.
      if (process.platform !== 'win32') {
        const symDb = path.join(dir, 'sym.sqlite');
        symlinkSync(dbPath, symDb);
        assert.equal(
          withReadonlyDb(symDb, () => 'bad'),
          null,
        );

        const targetDummy = path.join(dir, 'dummy.txt');
        writeFileSync(targetDummy, 'x');
        symlinkSync(targetDummy, `${dbPath}-journal`);
        assert.equal(
          withReadonlyDb(dbPath, () => 'bad'),
          null,
        );
        assert.equal(readSqliteVersionTag(dbPath), '');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  void it('fails closed on unreadable sidecars and rejects tmpdir inside codexHome while reading active DELETE journals safely', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-sql-edge-'));
    const walSidecar = path.join(dir, 'state_7.sqlite-wal');
    try {
      const delDb = path.join(dir, 'state_del_active.sqlite');
      const delWriter = new sqliteMod.DatabaseSync(delDb);
      delWriter.exec("PRAGMA journal_mode=DELETE; CREATE TABLE t (k TEXT); INSERT INTO t VALUES ('committed');");
      delWriter.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES ('uncommitted');");
      const beforeDel = snapshotDirectoryTree(dir);
      const delRows = withReadonlyDb(delDb, (db) => {
        const rows = db.prepare('SELECT k FROM t ORDER BY k').all() as Array<{ k: string }>;
        return rows.map((r) => r.k);
      });
      assert.equal(snapshotDirectoryTree(dir), beforeDel);
      assert.deepEqual(delRows, ['committed']);
      delWriter.exec('ROLLBACK;');
      delWriter.close();

      // Reject tmpdir overlapping codexHome or db directory.
      assert.equal(
        withReadonlyDb(delDb, () => 'should-not-run', { tmpdir: dir, codexHome: dir }),
        null,
      );

      // Unreadable -wal sidecar (EACCES) must fail closed instead of falling back to immutable=1.
      if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() !== 0) {
        const walDb = path.join(dir, 'state_7.sqlite');
        const walWriter = new sqliteMod.DatabaseSync(walDb);
        walWriter.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (k TEXT); INSERT INTO t VALUES ('v1');");
        walWriter.close();
        writeFileSync(walSidecar, 'unreadable-wal', 'utf8');
        chmodSync(walSidecar, 0o000);
        assert.equal(
          withReadonlyDb(walDb, () => 'should-not-run'),
          null,
        );
      }
    } finally {
      try {
        chmodSync(walSidecar, 0o600);
      } catch {
        // Ignore if not created.
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
