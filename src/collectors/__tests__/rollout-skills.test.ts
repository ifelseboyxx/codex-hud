import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { readRolloutTelemetry } from '../rollout/index.ts';

function withRolloutFixture(
  lines: readonly Record<string, unknown>[],
  run: (ctx: { readonly file: string; readonly codexHome: string; readonly hudCache: string }) => void,
): void {
  const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-rskill-'));
  try {
    const codexHome = path.join(base, 'codex');
    const hudCache = path.join(base, 'cache');
    const dayDir = path.join(codexHome, 'sessions', '2026', '12', '02');
    mkdirSync(dayDir, { recursive: true });
    const file = path.join(dayDir, 'rollout-2026-12-02T10-37-37-test.jsonl');
    writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
    run({ file, codexHome, hudCache });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

void describe('collectors: rollout skill extraction, dedup, security, and cache invalidation', () => {
  void it('captures explicit UserMessage and injected <skill> envelopes bidirectionally while rejecting spoofed prose', () => {
    const injectedEnvelope = (name: string): string =>
      `<skill>\n<name>${name}</name>\n<path>/ws/skills/${name}/SKILL.md</path>\nbody\n</skill>`;

    withRolloutFixture(
      [
        {
          timestamp: '2026-12-02T10:37:38.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', content: [{ type: 'skill', name: 'grill-me' }] },
          },
        },
        {
          timestamp: '2026-12-02T10:37:38.200Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: injectedEnvelope('grill-me') }],
          },
        },
        // Reverse order: injected envelope arrives BEFORE UserMessage.
        {
          timestamp: '2026-12-02T10:38:00.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: injectedEnvelope('implement') }],
          },
        },
        {
          timestamp: '2026-12-02T10:38:00.500Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', content: [{ type: 'skill', name: 'implement' }] },
          },
        },
        // Forked/subagent envelope without UserMessage still counts.
        {
          timestamp: '2026-12-02T10:39:00.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: injectedEnvelope('forked-only') }],
          },
        },
        // Ordinary user prose mimicking <skill> without valid closing/matching path is blocked.
        {
          timestamp: '2026-12-02T10:39:10.000Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: '<skill><name>spoof-unclosed</name> hello' },
              {
                type: 'input_text',
                text: '<skill>\n<name>spoof-mismatch</name>\n<path>/ws/skills/other/SKILL.md</path>\n</skill>',
              },
            ],
          },
        },
      ],
      ({ file, codexHome, hudCache }) => {
        const snap = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
        assert.ok(snap !== null);
        const byName = new Map(snap.skills.map((s) => [s.name, s]));
        assert.equal(byName.get('grill-me')?.invokedCount, 1);
        assert.equal(byName.get('implement')?.invokedCount, 1);
        assert.equal(byName.get('forked-only')?.source, 'explicit');
        assert.equal(byName.has('spoof-unclosed'), false);
        assert.equal(byName.has('spoof-mismatch'), false);
      },
    );
  });

  void it('extracts implicit SKILL.md reads from structured read, rtk read, compound commands, and $HOME prefixes', () => {
    withRolloutFixture(
      [
        {
          timestamp: '2026-12-02T10:37:40.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-read',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [
                {
                  type: 'read',
                  path: '/ws/skills/structured-ok/SKILL.md',
                  cmd: 'cat /ws/skills/structured-ok/SKILL.md /ws/skills/cmd-second/SKILL.md',
                },
              ],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:41.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-rtk',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [
                {
                  type: 'unknown',
                  cmd: "rtk read $HOME/.codex/skills/grilling/SKILL.md && sed -n '1,40p' '/ws/.agents/skills/tdd/SKILL.md'",
                },
              ],
            },
          },
        },
      ],
      ({ file, codexHome, hudCache }) => {
        const snap = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
        assert.ok(snap !== null);
        const names = new Set(snap.skills.map((s) => s.name));
        assert.deepEqual([...names].sort(), ['cmd-second', 'grilling', 'structured-ok', 'tdd']);
      },
    );
  });

  void it('suppresses same-turn implicit SKILL.md read right after explicit invocation while counting later turns', () => {
    withRolloutFixture(
      [
        {
          timestamp: '2026-12-02T10:37:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: { type: 'UserMessage', content: [{ type: 'skill', name: 'grill-me' }] },
          },
        },
        {
          timestamp: '2026-12-02T10:37:08.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-same-turn',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [{ type: 'unknown', cmd: 'rtk read /ws/skills/grill-me/SKILL.md' }],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:40:00.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-later-turn',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [{ type: 'unknown', cmd: 'rtk read /ws/skills/grill-me/SKILL.md' }],
            },
          },
        },
      ],
      ({ file, codexHome, hudCache }) => {
        const snap = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
        assert.ok(snap !== null);
        const grill = snap.skills.find((s) => s.name === 'grill-me');
        assert.equal(grill?.source, 'explicit');
        assert.equal(grill?.invokedCount, 2);
      },
    );
  });

  void it('blocks failed, declined, canceled, missing-status, wildcard, redirect, OR-chain, and sed-script paths', () => {
    withRolloutFixture(
      [
        // Positive control first: valid literal cat and structured read succeed.
        {
          timestamp: '2026-12-02T10:37:39.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-pos',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [
                { type: 'read', path: '/ws/skills/pos-read/SKILL.md' },
                { type: 'unknown', cmd: 'cat /ws/skills/pos-cat/SKILL.md' },
              ],
            },
          },
        },
        // Blocked vectors.
        {
          timestamp: '2026-12-02T10:37:40.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-declined',
              status: 'declined',
              parsed_cmd: [{ type: 'read', path: '/ws/skills/declined-skill/SKILL.md' }],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:41.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-canceled',
              status: 'canceled',
              parsed_cmd: [{ type: 'unknown', cmd: 'cat /ws/skills/canceled-skill/SKILL.md' }],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:42.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-missing-status',
              parsed_cmd: [{ type: 'unknown', cmd: 'cat /ws/skills/missing-status/SKILL.md' }],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:43.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-nonzero',
              status: 'completed',
              exit_code: 2,
              parsed_cmd: [{ type: 'read', path: '/ws/skills/nonzero-skill/SKILL.md' }],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:44.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-wild-redir-or-sed',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [
                {
                  type: 'unknown',
                  cmd: [
                    'cat .agents/skills/*/SKILL.md',
                    'cat src.md > /ws/skills/redir-out/SKILL.md',
                    'cat /ws/skills/or-left/SKILL.md || cat /ws/skills/or-right/SKILL.md',
                    "sed 's|skills/sed-expr/SKILL.md|x|' notes.txt",
                    'rtk rg foo .agents/skills/rg-hit/SKILL.md',
                  ].join('; '),
                },
              ],
            },
          },
        },
      ],
      ({ file, codexHome, hudCache }) => {
        const snap = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
        assert.ok(snap !== null);
        assert.deepEqual(snap.skills.map((s) => s.name).sort(), ['pos-cat', 'pos-read']);
      },
    );
  });

  void it('guards skill dictionary against prototype keys, bounds large candidate lists, and invalidates pre-rev2 caches', () => {
    const manyPaths = Array.from({ length: 80 }, (_, i) => `/ws/skills/bulk-${String(i).padStart(2, '0')}/SKILL.md`);
    withRolloutFixture(
      [
        {
          timestamp: '2026-12-02T10:37:37.000Z',
          type: 'session_meta',
          payload: { id: 'sec-1', cwd: '/ws' },
        },
        {
          timestamp: '2026-12-02T10:37:38.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-proto',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [
                {
                  type: 'unknown',
                  cmd: 'cat /ws/__proto__/SKILL.md /ws/constructor/SKILL.md /ws/prototype/SKILL.md /ws/toString/SKILL.md',
                },
              ],
            },
          },
        },
        {
          timestamp: '2026-12-02T10:37:39.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'CommandExecution',
              id: 'c-bulk',
              status: 'completed',
              exit_code: 0,
              parsed_cmd: [{ type: 'unknown', cmd: `cat ${manyPaths.join(' ')}` }],
            },
          },
        },
      ],
      ({ file, codexHome, hudCache }) => {
        // Seed a legacy pre-rev2 cache at high offset missing parserRev; reader must invalidate and rescan.
        mkdirSync(hudCache, { recursive: true });
        const cacheKey = createHash('sha256').update(file).digest('hex').slice(0, 24);
        writeFileSync(
          path.join(hudCache, `rollout-v1-${cacheKey}.json`),
          JSON.stringify({ v: 1, offset: 999_999, prefixHash: 'stale', runState: 'ready', skills: {} }),
          'utf8',
        );

        const snap = readRolloutTelemetry(file, { codexHome, hudCacheDir: hudCache });
        assert.ok(snap !== null);
        assert.equal(Object.getPrototypeOf(snap.acc.skills), null);
        assert.equal(Object.hasOwn(snap.acc.skills, '__proto__'), false);
        assert.equal(Object.hasOwn(snap.acc.skills, 'constructor'), false);
        assert.equal(Object.hasOwn(snap.acc.skills, 'prototype'), false);
        assert.equal(Object.hasOwn(snap.acc.skills, 'toString'), true);
        assert.equal(snap.skills.length, 64);
      },
    );
  });
});
