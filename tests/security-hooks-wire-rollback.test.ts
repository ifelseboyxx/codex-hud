import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { getHooksConfigPaths, unwireCodexHooks, wireCodexHooks } from '../src/cli/installer/hooks-config.ts';
import { CODEX_HOOK_EVENTS } from '../src/domain/hook-ownership.ts';
import { createRuntimeContext } from '../src/platform/runtime-context.ts';

function makeIsolatedCtx(base: string) {
  const codexHome = path.join(base, 'codex-home');
  const xdgConfig = path.join(base, 'xdg-config');
  const xdgCache = path.join(base, 'xdg-cache');
  mkdirSync(codexHome, { recursive: true });
  return createRuntimeContext({
    env: {
      HOME: base,
      USERPROFILE: base,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_CACHE_HOME: xdgCache,
      APPDATA: xdgConfig,
      LOCALAPPDATA: xdgCache,
    },
    homedir: base,
    cwd: base,
    nowMs: () => 1_700_000_000_000,
  });
}

void describe('security: hooks.json append-only wiring, ownership check, and byte-exact rollback', () => {
  void it('appends without shifting foreign hook indices and removes strictly owned entries on unwire', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-hooks-'));
    try {
      const ctx = makeIsolatedCtx(base);
      const paths = getHooksConfigPaths(ctx);
      const foreignGroup = {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: '/usr/local/bin/user-audit-hook', async: false }],
      };
      const foreignSecond = {
        hooks: [{ type: 'command', command: 'node /opt/other/cli.mjs hook-ingest', async: true }],
      };
      writeFileSync(
        paths.hooksPath,
        `${JSON.stringify({ hooks: { PreToolUse: [foreignGroup], Stop: [foreignSecond] } }, null, 2)}\n`,
        'utf8',
      );

      const ownedScript = path.join(base, 'dist', 'cli.mjs');
      const wired = wireCodexHooks(ctx, ownedScript);
      assert.equal(wired.addedEvents.length, CODEX_HOOK_EVENTS.length);
      assert.equal(existsSync(paths.backupPath), true);

      // Verify foreign hook remained strictly at index 0 (positional trust hash preserved).
      const afterWire = JSON.parse(readFileSync(paths.hooksPath, 'utf8')) as {
        hooks: Record<string, Array<Record<string, unknown>>>;
      };
      assert.deepEqual(afterWire.hooks.PreToolUse?.[0], foreignGroup);
      assert.equal(afterWire.hooks.PreToolUse?.length, 2);
      assert.deepEqual(afterWire.hooks.Stop?.[0], foreignSecond);
      assert.equal(afterWire.hooks.Stop?.length, 2);

      // Add a downstream foreign hook after ours to verify shift detection on unwire.
      const downstreamForeign = { hooks: [{ type: 'command', command: '/usr/local/bin/post-hook' }] };
      afterWire.hooks.PreToolUse?.push(downstreamForeign);
      writeFileSync(paths.hooksPath, `${JSON.stringify(afterWire, null, 2)}\n`, 'utf8');

      // Unwire removes only owned entries, keeps both foreign hooks, and reports shifted downstream event.
      const unwired = unwireCodexHooks(ctx, ownedScript);
      assert.equal(unwired.removedEvents.length, CODEX_HOOK_EVENTS.length);
      assert.deepEqual(unwired.shiftedDownstreamEvents, ['PreToolUse']);
      assert.equal(unwired.remainingForeignGroups, 3);
      assert.equal(existsSync(paths.backupPath), false);

      const afterUnwire = JSON.parse(readFileSync(paths.hooksPath, 'utf8')) as {
        hooks: Record<string, Array<Record<string, unknown>>>;
      };
      assert.deepEqual(afterUnwire.hooks.PreToolUse, [foreignGroup, downstreamForeign]);
      assert.deepEqual(afterUnwire.hooks.Stop, [foreignSecond]);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('aborts untouched on corrupted JSON and rolls back byte-for-byte on write failure', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-hooks-rb-'));
    try {
      const ctx = makeIsolatedCtx(base);
      const paths = getHooksConfigPaths(ctx);
      const ownedScript = path.join(base, 'dist', 'cli.mjs');

      // Corrupted JSON aborts untouched.
      const broken = '{ "hooks": [invalid';
      writeFileSync(paths.hooksPath, broken, 'utf8');
      assert.throws(() => wireCodexHooks(ctx, ownedScript), /Invalid JSON/);
      assert.equal(readFileSync(paths.hooksPath, 'utf8'), broken);

      // Valid JSON + injected failure on second transaction op rolls back both hooks.json and backup.
      const validBefore = `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo ok' }] }] } }, null, 2)}\n`;
      writeFileSync(paths.hooksPath, validBefore, 'utf8');
      assert.throws(
        () =>
          wireCodexHooks(ctx, ownedScript, {
            txOptions: {
              onBeforeOp(idx): void {
                if (idx === 1) throw new Error('disk full');
              },
            },
          }),
        /disk full/,
      );
      assert.equal(readFileSync(paths.hooksPath, 'utf8'), validBefore);
      assert.equal(existsSync(paths.backupPath), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('preserves mixed group foreign handlers, detects intra-group shifts, rejects concurrent edits and Codex Home overlap', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-hooks-mixed-'));
    try {
      const ctx = makeIsolatedCtx(base);
      const paths = getHooksConfigPaths(ctx);
      const ownedScript = path.join(base, 'dist', 'cli.mjs');
      const foreignHandler = { type: 'command', command: '/usr/local/bin/user-mixed-hook', async: false };
      const oldOwnedHandler = { type: 'command', command: `${ownedScript} hook-ingest`, async: false, timeout: 5 };

      writeFileSync(
        paths.hooksPath,
        `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [oldOwnedHandler, foreignHandler] }] } }, null, 2)}\n`,
        'utf8',
      );

      // Re-wiring updates owned handler in-place while keeping matcher and foreign sibling handler intact.
      const wired = wireCodexHooks(ctx, ownedScript);
      assert.ok(wired.updatedEvents.includes('PreToolUse'));
      const afterWire = JSON.parse(readFileSync(paths.hooksPath, 'utf8')) as {
        hooks: { PreToolUse: Array<{ matcher?: string; hooks: Array<{ command: string; async?: boolean }> }> };
      };
      assert.equal(afterWire.hooks.PreToolUse[0]?.matcher, 'Bash');
      assert.equal(afterWire.hooks.PreToolUse[0]?.hooks.length, 2);
      assert.equal(afterWire.hooks.PreToolUse[0]?.hooks[0]?.async, true);
      assert.deepEqual(afterWire.hooks.PreToolUse[0]?.hooks[1], foreignHandler);

      // Concurrent modification before write must abort with conflict error without clobbering external change.
      const externalEdit = `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo ext' }] }] } }, null, 2)}\n`;
      assert.throws(
        () =>
          unwireCodexHooks(ctx, ownedScript, {
            txOptions: {
              onBeforeOp(idx): void {
                if (idx === 0) writeFileSync(paths.hooksPath, externalEdit, 'utf8');
              },
            },
          }),
        /Concurrent modification/,
      );
      assert.equal(readFileSync(paths.hooksPath, 'utf8'), externalEdit);

      // Restore mixed group and verify intra-group handler shift detection on unwire.
      writeFileSync(paths.hooksPath, `${JSON.stringify(afterWire, null, 2)}\n`, 'utf8');
      const unwired = unwireCodexHooks(ctx, ownedScript);
      assert.ok(unwired.shiftedDownstreamEvents.includes('PreToolUse'));
      const afterUnwire = JSON.parse(readFileSync(paths.hooksPath, 'utf8')) as {
        hooks: { PreToolUse: Array<{ matcher?: string; hooks: unknown[] }> };
      };
      assert.equal(afterUnwire.hooks.PreToolUse[0]?.matcher, 'Bash');
      assert.deepEqual(afterUnwire.hooks.PreToolUse[0]?.hooks, [foreignHandler]);

      // Hud Home overlapping Codex Home must fail before creating lock/backup files.
      const overlapCodex = path.join(base, 'codex-overlap');
      mkdirSync(overlapCodex, { recursive: true });
      const badCtx = createRuntimeContext({
        env: {
          HOME: base,
          USERPROFILE: base,
          CODEX_HOME: overlapCodex,
          XDG_CONFIG_HOME: overlapCodex,
          XDG_CACHE_HOME: overlapCodex,
          APPDATA: overlapCodex,
          LOCALAPPDATA: overlapCodex,
        },
        homedir: base,
        cwd: base,
      });
      assert.throws(() => wireCodexHooks(badCtx, ownedScript), /inside Codex Home/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
