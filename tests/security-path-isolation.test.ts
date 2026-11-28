import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readRolloutTelemetry } from '../src/collectors/rollout/index.ts';
import { readRegularJsonBoundedSync, writeHudCacheFile } from '../src/platform/atomic-fs.ts';
import { resolveSafeCodexReadPath } from '../src/platform/safe-path.ts';

function hashDirRecursive(root: string): string {
  const h = createHash('sha256');
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(dir, entry.name);
      h.update(path.relative(root, abs));
      h.update('\0');
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        h.update(readFileSync(abs));
        h.update('\0');
      }
    }
  };
  walk(root);
  return h.digest('hex');
}

void describe('security: path isolation, symlink refusal, and private cache enforcement', () => {
  void it('reads valid rollout with zero Codex Home mutation while blocking symlinks and denied host assets', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-path-'));
    try {
      const codexHome = path.join(base, 'codex-home');
      const hudCache = path.join(base, 'hud-cache');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });
      mkdirSync(path.join(codexHome, 'shell_snapshots'), { recursive: true });

      const rollout = path.join(dayDir, 'rollout-2026-11-28T10-00-00-demo.jsonl');
      writeFileSync(
        rollout,
        `${JSON.stringify({ timestamp: '2026-11-28T10:00:00.000Z', type: 'turn_context', payload: { model: 'gpt-5.3-codex', effort: 'high' } })}\n`,
        'utf8',
      );
      const authFile = path.join(codexHome, 'auth.json');
      writeFileSync(authFile, '{"token":"secret"}\n', 'utf8');
      writeFileSync(path.join(codexHome, 'config.toml'), 'model = "x"\n', 'utf8');
      writeFileSync(path.join(codexHome, 'shell_snapshots', '1.sh'), 'export SECRET=1\n', 'utf8');

      // Positive control: valid rollout reads cleanly and Codex Home remains byte-identical.
      const beforeHash = hashDirRecursive(codexHome);
      const snap = readRolloutTelemetry(rollout, { codexHome, hudCacheDir: hudCache });
      assert.ok(snap !== null);
      assert.equal(snap.acc.model, 'gpt-5.3-codex');
      assert.equal(hashDirRecursive(codexHome), beforeHash);

      // Denied assets fail closed.
      assert.equal(resolveSafeCodexReadPath(codexHome, 'auth.json'), null);
      assert.equal(resolveSafeCodexReadPath(codexHome, 'config.toml'), null);
      assert.equal(resolveSafeCodexReadPath(codexHome, 'shell_snapshots/1.sh'), null);
      assert.equal(resolveSafeCodexReadPath(codexHome, 'thread_history_1.sqlite'), null);
      assert.equal(resolveSafeCodexReadPath(codexHome, 'sessions/../../auth.json'), null);

      // Writing cache into Codex Home is refused.
      assert.throws(
        () =>
          writeHudCacheFile(path.join(codexHome, 'evil.json'), '{}', {
            codexHome,
            hudRoot: hudCache,
          }),
        /Refusing write inside Codex Home/,
      );

      if (process.platform !== 'win32') {
        // Symlink inside sessions/ pointing to auth.json is blocked.
        const symRollout = path.join(dayDir, 'rollout-2026-11-28T10-00-01-sym.jsonl');
        symlinkSync(authFile, symRollout);
        assert.equal(resolveSafeCodexReadPath(codexHome, symRollout), null);
        assert.equal(readRolloutTelemetry(symRollout, { codexHome, hudCacheDir: hudCache }), null);

        // Private cache refuses world-readable 0o644 files.
        const okCache = path.join(hudCache, 'good.json');
        writeHudCacheFile(okCache, '{"ok":true}', { codexHome, hudRoot: hudCache });
        assert.deepEqual(readRegularJsonBoundedSync(okCache, 4096, { requirePrivateMode: true }), { ok: true });
        chmodSync(okCache, 0o644);
        assert.equal(readRegularJsonBoundedSync(okCache, 4096, { requirePrivateMode: true }), null);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
