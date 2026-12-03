import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseGitPorcelainV2 } from '../git.ts';
import { readRolloutTelemetry } from '../rollout/index.ts';

void describe('collectors: rollout incremental parser and git porcelain v2', () => {
  void it('tracks incremental offsets, suppresses compaction sentinel, preserves codex quota, and handles rewrite', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-rollout-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudCache = path.join(base, 'cache');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });
      const file = path.join(dayDir, 'rollout-2026-11-28T10-00-00-inc.jsonl');

      const lines1 = [
        JSON.stringify({
          timestamp: '2026-11-28T10:00:00.000Z',
          type: 'session_meta',
          payload: { id: 't1', cwd: '/ws' },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:01.000Z',
          type: 'turn_context',
          payload: { model: 'gpt-5.3', effort: 'high' },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:02.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              model_context_window: 475_000,
              last_token_usage: {
                input_tokens: 400_000,
                cached_input_tokens: 380_000,
                output_tokens: 100,
                total_tokens: 400_100,
              },
            },
            rate_limits: {
              limit_id: 'codex',
              primary: { used_percent: 20, window_minutes: 300, resets_at: 1800000000 },
              secondary: null,
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:03.000Z',
          type: 'event_msg',
          payload: { type: 'token_count', rate_limits: { limit_id: 'premium', primary: null, secondary: null } },
        }),
        JSON.stringify({ timestamp: '2026-11-28T10:00:04.000Z', type: 'compacted', payload: {} }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:05.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              model_context_window: 475_000,
              last_token_usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, total_tokens: 0 },
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:06.000Z',
          type: 'response_item',
          payload: { type: 'custom_tool_call', call_id: 'c1', name: 'exec' },
        }),
      ];
      writeFileSync(file, `${lines1.join('\n')}\n`, 'utf8');

      const snap1 = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
      assert.ok(snap1 !== null);
      assert.equal(snap1.acc.sessionStartedAtMs, Date.parse('2026-11-28T10:00:00.000Z'));
      assert.equal(snap1.acc.contextUsedTokens, 400_000);
      assert.equal(snap1.acc.compactionCount, 1);
      assert.equal(snap1.acc.rateLimits?.primary?.usedPercent, 20);
      assert.equal(
        snap1.tools.some((t) => t.id === 'c1' && t.status === 'running'),
        true,
      );

      // Append completion and verify incremental cache picks up only delta.
      const lines2 = [
        JSON.stringify({
          timestamp: '2026-11-28T10:00:08.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            started_at_ms: 1000,
            completed_at_ms: 2000,
            content_token_count: 50,
            item: { type: 'AgentMessage', id: 'm1' },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T10:00:09.000Z',
          type: 'event_msg',
          payload: { type: 'task_complete', time_to_first_token_ms: 1850 },
        }),
      ];
      appendFileSync(file, `${lines2.join('\n')}\n`, 'utf8');

      const snap2 = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
      assert.ok(snap2 !== null);
      assert.equal(snap2.acc.lastTurnTtftMs, 1850);
      assert.equal(snap2.acc.decodeTokensPerSec, 50);
      assert.equal(
        snap2.tools.some((t) => t.status === 'running'),
        false,
      );

      // In-place rewrite resets cache via prefix hash check and normalizes dotted MCP server keys & unknown exec targets.
      writeFileSync(
        file,
        [
          JSON.stringify({
            timestamp: '2026-11-28T10:01:00.000Z',
            type: 'turn_context',
            payload: { model: 'gpt-6.0' },
          }),
          JSON.stringify({
            timestamp: '2026-11-28T10:01:01.000Z',
            type: 'world_state',
            payload: { state: { tools: { 'mcp__cua_repl.js': {}, 'mcp__cua_repl::eval': {} } } },
          }),
          JSON.stringify({
            timestamp: '2026-11-28T10:01:02.000Z',
            type: 'event_msg',
            payload: {
              type: 'item_completed',
              item: { type: 'CommandExecution', id: 'u1', status: 'completed', parsed_cmd: [{ type: 'unknown' }] },
            },
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      const snap3 = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
      assert.ok(snap3 !== null);
      assert.equal(snap3.acc.model, 'gpt-6.0');
      assert.equal(snap3.acc.compactionCount, 0);
      assert.deepEqual(snap3.acc.loadedMcpServers, ['cua_repl']);
      assert.equal(snap3.tools[0]?.target, null);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('parses git status --porcelain=v2 --branch --show-stash output accurately', () => {
    const parsed = parseGitPorcelainV2(
      [
        '# branch.oid abc1234',
        '# branch.head main',
        '# branch.ab +2 -1',
        '# stash 3',
        '1 M. N... 100644 100644 100644 a b src/a.ts',
        '1 .M N... 100644 100644 100644 a b src/b.ts',
        '1 .D N... 100644 100644 100644 a b src/del.ts',
        '2 R. N... 100644 100644 100644 a b R100 src/new.ts\tsrc/old.ts',
        'u UU N... 100644 100644 100644 100644 a b c src/conflict.ts',
        '? untracked.txt',
      ].join('\n'),
    );
    assert.deepEqual(parsed, {
      branch: 'main',
      detached: false,
      dirty: true,
      changedFiles: 6,
      staged: 2,
      unstaged: 2,
      untracked: 1,
      deleted: 1,
      renamed: 1,
      conflicted: 1,
      stash: 3,
      ahead: 2,
      behind: 1,
    });
  });

  void it('preserves authoritative header start timestamp on >4 MiB rollouts and parses filename local time fallback', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-rollout-start-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudCache = path.join(base, 'cache');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });

      // >4 MiB rollout: cold tail scan must preserve 10:00Z header start instead of 15:00Z tail event.
      const bigFile = path.join(dayDir, 'rollout-2026-11-28T18-00-00-big.jsonl');
      const headerLine = JSON.stringify({
        timestamp: '2026-11-28T10:00:05.000Z',
        type: 'session_meta',
        payload: { id: 'big-1', cwd: '/ws', timestamp: '2026-11-28T10:00:00.000Z' },
      });
      const padLine = JSON.stringify({
        timestamp: '2026-11-28T12:00:00.000Z',
        type: 'response_item',
        payload: { type: 'message', text: 'x'.repeat(2000) },
      });
      const tailLine = JSON.stringify({
        timestamp: '2026-11-28T15:00:00.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-6.2-sol' },
      });
      const padCount = Math.ceil((4.3 * 1024 * 1024) / (padLine.length + 1));
      writeFileSync(
        bigFile,
        `${headerLine}\n${Array.from({ length: padCount }, () => padLine).join('\n')}\n${tailLine}\n`,
        'utf8',
      );

      const bigSnap = readRolloutTelemetry(bigFile, { codexHome, hudCacheDir: hudCache });
      assert.ok(bigSnap !== null);
      assert.equal(bigSnap.acc.sessionStartedAtMs, Date.parse('2026-11-28T10:00:00.000Z'));
      assert.equal(bigSnap.acc.model, 'gpt-6.2-sol');

      // Filename local-time fallback when header has no timestamp.
      const localFile = path.join(dayDir, 'rollout-2026-11-28T10-30-15-local.jsonl');
      writeFileSync(
        localFile,
        `${JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6.2-sol' } })}\n`,
        'utf8',
      );
      const localSnap = readRolloutTelemetry(localFile, { codexHome, hudCacheDir: hudCache });
      assert.ok(localSnap !== null);
      assert.equal(localSnap.acc.sessionStartedAtMs, new Date(2026, 10, 28, 10, 30, 15, 0).getTime());
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('parses YOLO, granular approval, and disabled or read-only sandbox transitions incrementally across rollout events', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-rollout-policy-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudCache = path.join(base, 'cache');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });

      const yoloFile = path.join(dayDir, 'rollout-2026-11-28T10-00-00-yolo.jsonl');
      writeFileSync(
        yoloFile,
        `${JSON.stringify({
          timestamp: '2026-11-28T10:00:00.000Z',
          type: 'turn_context',
          payload: {
            model: 'gpt-5.4',
            approval_policy: 'never',
            sandbox_policy: { type: 'danger-full-access' },
          },
        })}\n`,
        'utf8',
      );

      const initialSnap = readRolloutTelemetry(yoloFile, { codexHome, hudCacheDir: hudCache });
      assert.ok(initialSnap !== null);
      assert.equal(initialSnap.acc.approvalPolicy, 'never');
      assert.equal(initialSnap.acc.sandboxPolicy, 'danger-full-access');

      appendFileSync(
        yoloFile,
        `${JSON.stringify({
          timestamp: '2026-11-28T10:00:01.000Z',
          type: 'turn_context',
          payload: {
            approval_policy: 'on-request',
            sandbox_policy: { type: 'read-only' },
          },
        })}\n`,
        'utf8',
      );
      const readOnlySnap = readRolloutTelemetry(yoloFile, { codexHome, hudCacheDir: hudCache });
      assert.ok(readOnlySnap !== null);
      assert.equal(readOnlySnap.acc.approvalPolicy, 'on-request');
      assert.equal(readOnlySnap.acc.sandboxPolicy, 'read-only');

      appendFileSync(
        yoloFile,
        `${JSON.stringify({
          timestamp: '2026-11-28T10:00:02.000Z',
          type: 'thread_settings_applied',
          payload: {
            thread_settings: {
              approval_policy: { granular: { sandbox_approval: false, rules: false } },
              sandbox_policy: { type: 'disabled' },
            },
          },
        })}\n`,
        'utf8',
      );

      const updatedSnap = readRolloutTelemetry(yoloFile, { codexHome, hudCacheDir: hudCache });
      assert.ok(updatedSnap !== null);
      assert.equal(updatedSnap.acc.approvalPolicy, 'granular');
      assert.equal(updatedSnap.acc.sandboxPolicy, 'danger-full-access');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
