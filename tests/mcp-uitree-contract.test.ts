import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { PRESET_IDS } from '../src/domain/schema.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import {
  createFallbackUiTree,
  measureUiTree,
  renderMcpUiTree,
  UITREE_MAX_NODES,
} from '../src/render/surfaces/mcp-uitree.ts';
import { assertValidCodexUiTreeJson } from './lib/codex-uitree-validator.ts';

void describe('host-contract: Codex CLI 0.172+ UiTree wire compliance', () => {
  void it('emits serde(deny_unknown_fields)-compliant UiTree across all presets for 0.172 baseline, 0.174 v2, and fallback', () => {
    const base = {
      ...createPreviewSessionState(),
      pendingApproval: { toolName: 'exec', sinceMs: PREVIEW_FIXTURE_NOW_MS - 1000 },
    };

    for (const preset of PRESET_IDS) {
      const eff = resolveEffectiveConfig(createDefaultHudConfig(preset));
      const v1Tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...base, cliVersion: '0.172.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      assertValidCodexUiTreeJson(JSON.stringify(v1Tree), { allowV2: false });

      const v2Tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...base, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      const v2Json = JSON.stringify(v2Tree);
      assertValidCodexUiTreeJson(v2Json, { allowV2: true });
      if (preset === 'full') {
        assert.ok(v2Json.includes('"type":"badge"'));
        assert.ok(v2Json.includes('"type":"col"'));
        assert.ok(v2Json.includes('"wrap":"nowrap"'));
        assert.ok(v2Json.includes('codex-hud'));
        assert.ok(v2Json.includes('git:('));
        assert.ok(v2Json.includes('◷ '));
        assert.ok(v2Json.includes('52.4 token/s'));
        assert.ok(v2Json.includes('Context '));
        assert.ok(v2Json.includes('███'));
        assert.ok(v2Json.includes('3h15m'));
        assert.ok(v2Json.includes('4d7h'));
        assert.ok(v2Json.includes('~0% 1d23h'));
        assert.ok(v2Json.includes('exec'));
        assert.ok(v2Json.includes('codebase-design ×2, tdd'));
        assert.ok(v2Json.includes('◐ context7, github'));
      }
    }

    assertValidCodexUiTreeJson(JSON.stringify(createFallbackUiTree('codex-hud')), { allowV2: false });
  });

  void it('accepts minimal valid wire payloads while rejecting legacy flat nodes and invalid color or badge fields', () => {
    // Positive controls.
    assertValidCodexUiTreeJson(
      JSON.stringify({
        type: 'row',
        props: { gap: 1, wrap: 'wrap' },
        children: [{ type: 'text', props: { color: 'status-metadata' }, children: ['ok'] }],
      }),
      { allowV2: false },
    );
    assertValidCodexUiTreeJson(JSON.stringify({ type: 'badge', props: { color: 'warning' }, children: ['ok'] }), {
      allowV2: true,
    });

    // Negative injections matching prior wire regressions.
    assert.throws(() =>
      assertValidCodexUiTreeJson(JSON.stringify({ type: 'row', gap: 1, children: [] }), { allowV2: false }),
    );
    assert.throws(() =>
      assertValidCodexUiTreeJson(JSON.stringify({ type: 'text', props: { color: 'dim' }, children: ['x'] }), {
        allowV2: false,
      }),
    );
    assert.throws(() =>
      assertValidCodexUiTreeJson(JSON.stringify({ type: 'badge', props: { tone: 'warning' }, children: ['x'] }), {
        allowV2: true,
      }),
    );
  });

  void it('keeps high-load 12-tool full-badge UiTree well within 256 nodes without truncating trailing Agents', () => {
    const base = createPreviewSessionState();
    const nowSec = Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000);
    const stressTools = Array.from({ length: 12 }, (_, idx) => ({
      id: `tool-${idx}`,
      name: `tool_${String(idx + 1).padStart(2, '0')}`,
      target: null,
      status: (idx === 0 ? 'running' : idx === 1 ? 'failed' : 'completed') as 'running' | 'failed' | 'completed',
      startedAtMs: PREVIEW_FIXTURE_NOW_MS - (idx + 2) * 1000,
      completedAtMs: idx === 0 ? null : PREVIEW_FIXTURE_NOW_MS - idx * 1000,
      durationMs: idx === 0 ? null : 200,
    }));
    stressTools.push(
      {
        id: 'tool-0-fail',
        name: 'tool_01',
        target: null,
        status: 'failed',
        startedAtMs: PREVIEW_FIXTURE_NOW_MS - 5000,
        completedAtMs: PREVIEW_FIXTURE_NOW_MS - 4800,
        durationMs: 200,
      },
      {
        id: 'tool-1-ok',
        name: 'tool_02',
        target: null,
        status: 'completed',
        startedAtMs: PREVIEW_FIXTURE_NOW_MS - 6000,
        completedAtMs: PREVIEW_FIXTURE_NOW_MS - 5800,
        durationMs: 200,
      },
    );
    const stressState = {
      ...base,
      sameCwdSessionCount: 3,
      pendingApproval: { toolName: 'exec', sinceMs: PREVIEW_FIXTURE_NOW_MS - 1000 },
      latestRequestUsage: {
        inputTokens: 50_000,
        cachedInputTokens: 10_000,
        timestampMs: PREVIEW_FIXTURE_NOW_MS - 3_000,
        model: 'gpt-5.3-codex',
        compactedSincePrev: false,
      },
      previousRequestUsage: {
        inputTokens: 50_000,
        cachedInputTokens: 45_000,
        timestampMs: PREVIEW_FIXTURE_NOW_MS - 18_000,
        model: 'gpt-5.3-codex',
        compactedSincePrev: false,
      },
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 52, windowMinutes: 300, resetsAtSec: nowSec + 13_860 },
        secondary: { usedPercent: 58, windowMinutes: 10_080, resetsAtSec: nowSec + 370_800 },
        observedAtMs: PREVIEW_FIXTURE_NOW_MS - 3_600_000,
        isCrossSessionFallback: true,
      },
      git: {
        branch: 'feat/stress-all-flags',
        detached: false,
        dirty: true,
        staged: 2,
        unstaged: 3,
        untracked: 1,
        deleted: 1,
        renamed: 1,
        conflicted: 1,
        stash: 2,
        ahead: 3,
        behind: 2,
      },
      tools: stressTools,
    };

    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      const tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...stressState, cliVersion: ver }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      const rawJson = JSON.stringify(tree);
      assertValidCodexUiTreeJson(rawJson, { allowV2 });
      const stats = measureUiTree(tree);
      assert.ok(stats.nodes <= UITREE_MAX_NODES, `${ver} exceeded node cap: ${stats.nodes}`);
      assert.ok(rawJson.includes('tool_12'), `${ver} clipped 12th tool`);
      assert.ok(rawJson.includes('(!1)'), `${ver} dropped mixed failure count on tool_01/tool_02`);
      assert.ok(rawJson.includes('Agents ('), `${ver} clipped trailing Agents category at ${stats.nodes} nodes`);
    }
  });
});
