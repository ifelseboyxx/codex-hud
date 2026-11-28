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

  void it('parses git status --porcelain=v2 --branch output accurately', () => {
    const parsed = parseGitPorcelainV2(
      [
        '# branch.oid abc1234',
        '# branch.head main',
        '# branch.ab +2 -1',
        '1 M. N... 100644 100644 100644 a b src/a.ts',
        '1 .M N... 100644 100644 100644 a b src/b.ts',
        '? untracked.txt',
      ].join('\n'),
    );
    assert.deepEqual(parsed, {
      branch: 'main',
      detached: false,
      dirty: true,
      staged: 1,
      unstaged: 1,
      untracked: 1,
      ahead: 2,
      behind: 1,
    });
  });
});
