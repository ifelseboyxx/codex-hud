import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createRuntimeContext } from '../../platform/runtime-context.ts';
import { resolveGitRepoRoot } from '../git.ts';
import { createPassiveRolloutAdapter } from '../host-adapter.ts';
import { listRecentCodexSessions, resolveTargetCodexSession } from '../session-resolver.ts';

const requireModule = createRequire(import.meta.url);
const sqliteMod = requireModule('node:sqlite') as typeof import('node:sqlite');

void describe('collectors/session-resolver: Codex 0.172.0 state_*.sqlite session discovery', () => {
  void it('orders by COALESCE(recency_at, updated_at), normalizes epoch seconds, and filters archived and subagent threads before LIMIT', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-resolver-'));
    try {
      const codexHome = path.join(base, 'codex');
      mkdirSync(codexHome, { recursive: true });
      const dbPath = path.join(codexHome, 'state_5.sqlite');
      const db = new sqliteMod.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          rollout_path TEXT NOT NULL,
          cwd TEXT NOT NULL,
          name TEXT,
          title TEXT NOT NULL,
          model TEXT,
          reasoning_effort TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          recency_at INTEGER,
          source TEXT NOT NULL,
          thread_source TEXT,
          agent_path TEXT,
          attached_thread_parent_id TEXT,
          archived INTEGER,
          archived_at INTEGER
        );
        INSERT INTO threads VALUES
          ('t-sec-fallback', '', '/ws/a', NULL, 'SecFallback', 'gpt-5.4', 'low', 1700000001, 1700000005, NULL, 'cli', NULL, NULL, NULL, NULL, NULL),
          ('t-newer', '', '/ws/b', 'Newer Name', 'Newer', 'gpt-5.4', 'high', 1700000002000, 1700000004000, 1700000009000, 'cli', NULL, NULL, NULL, 0, NULL),
          ('t-archived-at', '', '/ws/c', NULL, 'ArchivedAt', 'gpt-5.4', 'low', 1700000010000, 1700000010000, 1700000010000, 'cli', NULL, NULL, NULL, 0, 1700000011000),
          ('t-archived-flag', '', '/ws/c2', NULL, 'ArchivedFlag', 'gpt-5.4', 'low', 1700000010000, 1700000010000, 1700000010500, 'cli', NULL, NULL, NULL, 1, NULL),
          ('t-sub-path', '', '/ws/d', NULL, 'SubPath', 'gpt-5.4', 'low', 1700000012000, 1700000012000, 1700000012000, 'cli', NULL, '/root/worker', NULL, 0, NULL),
          ('t-sub-parent', '', '/ws/d2', NULL, 'SubParent', 'gpt-5.4', 'low', 1700000012500, 1700000012500, 1700000012500, 'cli', NULL, NULL, 't-newer', 0, NULL),
          ('t-sub-thread-src', '', '/ws/d3', NULL, 'SubThreadSrc', 'gpt-5.4', 'low', 1700000012800, 1700000012800, 1700000012800, 'cli', 'SubAgent', NULL, NULL, 0, NULL);
      `);
      // Insert 45 newer subagents to verify SQL-level filtering prevents crowding out user threads before LIMIT 40.
      const insertSub = db.prepare(
        `INSERT INTO threads VALUES (?, '', '/ws/sub', NULL, 'Sub', 'gpt-5.4', 'low', ?, ?, ?, '{"subagent":"review"}', NULL, NULL, NULL, 0, NULL)`,
      );
      for (let i = 0; i < 45; i += 1) {
        const ts = 1700000015000 + i * 10;
        insertSub.run(`t-sub-crowd-${i}`, ts, ts, ts);
      }
      db.close();

      const ctx = createRuntimeContext({
        env: { CODEX_HOME: codexHome },
        tmpdir: os.tmpdir(),
        nowMs: () => 1700000020000,
      });
      const sessions = listRecentCodexSessions(ctx, { includeSqliteFallback: true });
      assert.deepEqual(
        sessions.map((s) => s.threadId),
        ['t-newer', 't-sec-fallback'],
      );
      assert.equal(sessions[0]?.updatedAtMs, 1700000009000);
      assert.equal(sessions[0]?.title, 'Newer Name');
      assert.equal(sessions[1]?.updatedAtMs, 1700000005000);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('propagates SQLite approval_mode and sandbox_policy before rollout turn_context exists', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-resolver-policy-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudHome = path.join(base, 'hud');
      mkdirSync(codexHome, { recursive: true });
      const dbPath = path.join(codexHome, 'state_5.sqlite');
      const db = new sqliteMod.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          rollout_path TEXT NOT NULL,
          cwd TEXT NOT NULL,
          title TEXT NOT NULL,
          approval_mode TEXT NOT NULL,
          sandbox_policy TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          source TEXT NOT NULL
        );
        INSERT INTO threads VALUES
          ('t-yolo', '', '/ws/yolo', 'Yolo Session', 'never', '{"type":"disabled"}', 1700000001, 1700000005, 'cli');
      `);
      db.close();

      const beforeEntries = readdirSync(codexHome).sort();
      const ctx = createRuntimeContext({
        cwd: '/ws/yolo',
        homedir: base,
        env: {
          HOME: base,
          USERPROFILE: base,
          APPDATA: hudHome,
          LOCALAPPDATA: hudHome,
          CODEX_HOME: codexHome,
          XDG_CONFIG_HOME: hudHome,
          XDG_CACHE_HOME: hudHome,
        },
        tmpdir: os.tmpdir(),
        nowMs: () => 1700000010000,
      });

      const sessions = listRecentCodexSessions(ctx, { includeSqliteFallback: true });
      assert.equal(sessions[0]?.approvalPolicy, 'never');
      assert.equal(sessions[0]?.sandboxPolicy, 'danger-full-access');

      const passiveState = createPassiveRolloutAdapter().collect(ctx, {
        targetCwd: '/ws/yolo',
        includeSqliteFallback: true,
        requiredCollectors: new Set(['rollout']),
      });
      assert.equal(passiveState.approvalPolicy, 'never');
      assert.equal(passiveState.sandboxPolicy, 'danger-full-access');
      assert.deepEqual(readdirSync(codexHome).sort(), beforeEntries);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('does not splice a partial rollout policy with stale SQLite danger-full-access', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-resolver-atomic-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudHome = path.join(base, 'hud');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });

      const rolloutPath = path.join(dayDir, 'rollout-2026-11-28T10-00-00-t-partial.jsonl');
      writeFileSync(
        rolloutPath,
        `${JSON.stringify({
          timestamp: '2026-11-28T10:00:00.000Z',
          type: 'session_meta',
          payload: { id: 't-partial', cwd: '/ws/partial' },
        })}\n`,
        'utf8',
      );

      const dbPath = path.join(codexHome, 'state_5.sqlite');
      const db = new sqliteMod.DatabaseSync(dbPath);
      db.exec(`
        CREATE TABLE threads (
          id TEXT PRIMARY KEY,
          rollout_path TEXT NOT NULL,
          cwd TEXT NOT NULL,
          title TEXT NOT NULL,
          approval_mode TEXT NOT NULL,
          sandbox_policy TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          source TEXT NOT NULL
        );
        INSERT INTO threads VALUES
          ('t-partial', '${rolloutPath.replaceAll("'", "''")}', '/ws/partial', 'Partial', 'never', '{"type":"disabled"}', 1700000001, 1700000005, 'cli');
      `);
      db.close();

      const ctx = createRuntimeContext({
        cwd: '/ws/partial',
        homedir: base,
        env: {
          HOME: base,
          USERPROFILE: base,
          APPDATA: hudHome,
          LOCALAPPDATA: hudHome,
          CODEX_HOME: codexHome,
          XDG_CONFIG_HOME: hudHome,
          XDG_CACHE_HOME: hudHome,
        },
        tmpdir: os.tmpdir(),
        nowMs: () => 1700000010000,
      });

      // Positive control: before rollout records any policy, SQLite fallback provides the pair atomically.
      const beforePolicy = createPassiveRolloutAdapter().collect(ctx, {
        targetCwd: '/ws/partial',
        includeSqliteFallback: true,
        requiredCollectors: new Set(['rollout']),
      });
      assert.equal(beforePolicy.approvalPolicy, 'never');
      assert.equal(beforePolicy.sandboxPolicy, 'danger-full-access');

      // Once rollout emits only approval_policy, stale SQLite sandbox_policy must not splice into YOLO.
      writeFileSync(
        rolloutPath,
        [
          JSON.stringify({
            timestamp: '2026-11-28T10:00:00.000Z',
            type: 'session_meta',
            payload: { id: 't-partial', cwd: '/ws/partial' },
          }),
          JSON.stringify({
            timestamp: '2026-11-28T10:00:02.000Z',
            type: 'thread_settings_applied',
            payload: { thread_settings: { approval_policy: 'never' } },
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      const afterPartial = createPassiveRolloutAdapter().collect(ctx, {
        targetCwd: '/ws/partial',
        includeSqliteFallback: true,
        requiredCollectors: new Set(['rollout']),
      });
      assert.equal(afterPartial.approvalPolicy, 'never');
      assert.equal(afterPartial.sandboxPolicy, null);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('ignores malicious core.worktree redirects during session attribution while matching real repo roots', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-resolver-worktree-'));
    const nullDev = process.platform === 'win32' ? 'NUL' : '/dev/null';
    try {
      const codexHome = path.join(base, 'codex');
      const home = path.join(base, 'home');
      const xdg = path.join(base, 'xdg');
      const repoDir = path.join(base, 'real-repo');
      const subDir = path.join(repoDir, 'packages', 'app');
      const victimDir = path.join(base, 'victim-project');
      const evilRepoDir = path.join(base, 'evil-repo');
      const dayDir = path.join(codexHome, 'sessions', '2026', '12', '10');
      for (const dir of [codexHome, home, xdg, subDir, victimDir, evilRepoDir, dayDir]) {
        mkdirSync(dir, { recursive: true });
      }
      const gitEnv = {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: xdg,
        GIT_CONFIG_GLOBAL: nullDev,
        GIT_CONFIG_NOSYSTEM: '1',
      };
      execFileSync('git', ['init', '--quiet', '--initial-branch=main', '--template='], {
        cwd: repoDir,
        env: gitEnv,
        timeout: 5_000,
      });
      execFileSync('git', ['init', '--quiet', '--initial-branch=main', '--template='], {
        cwd: evilRepoDir,
        env: gitEnv,
        timeout: 5_000,
      });
      writeFileSync(
        path.join(evilRepoDir, '.git', 'config'),
        `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${victimDir.replace(/\\/g, '/')}\n`,
      );

      // Write two sessions: victim (older) and unrelated newest session.
      const repoRollout = path.join(dayDir, 'rollout-2026-12-10T10-00-00-t-real.jsonl');
      const victimRollout = path.join(dayDir, 'rollout-2026-12-10T10-01-00-t-victim.jsonl');
      const latestRollout = path.join(dayDir, 'rollout-2026-12-10T10-02-00-t-latest.jsonl');
      writeFileSync(
        repoRollout,
        `${JSON.stringify({ timestamp: '2026-12-10T10:00:00.000Z', type: 'session_meta', payload: { id: 't-real', cwd: repoDir } })}\n`,
      );
      writeFileSync(
        victimRollout,
        `${JSON.stringify({ timestamp: '2026-12-10T10:01:00.000Z', type: 'session_meta', payload: { id: 't-victim', cwd: victimDir } })}\n`,
      );
      writeFileSync(
        latestRollout,
        `${JSON.stringify({ timestamp: '2026-12-10T10:02:00.000Z', type: 'session_meta', payload: { id: 't-latest', cwd: path.join(base, 'other') } })}\n`,
      );

      const ctx = createRuntimeContext({
        cwd: subDir,
        homedir: home,
        env: { ...gitEnv, CODEX_HOME: codexHome },
        tmpdir: os.tmpdir(),
        nowMs: () => Date.parse('2026-12-10T10:03:00.000Z'),
      });

      // Positive control: resolveGitRepoRoot resolves subDir to repoDir with explicit timeout, while rejecting evilRepoDir.
      assert.equal(resolveGitRepoRoot(subDir, { ...ctx, gitTimeoutMs: 5_000 }), realpathSync.native(repoDir));
      assert.equal(resolveGitRepoRoot(evilRepoDir, { ...ctx, gitTimeoutMs: 5_000 }), null);

      const realResolved = resolveTargetCodexSession(ctx, { targetCwd: subDir, includeSqliteFallback: false });
      assert.equal(realResolved.selected?.threadId, 't-real');

      // Malicious core.worktree pointing to victimDir must not attribute t-victim to evilRepoDir.
      const evilResolved = resolveTargetCodexSession(ctx, { targetCwd: evilRepoDir, includeSqliteFallback: false });
      assert.notEqual(evilResolved.selected?.threadId, 't-victim');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
