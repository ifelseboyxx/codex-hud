import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { PRESET_IDS } from '../src/domain/schema.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { createFallbackUiTree, renderMcpUiTree } from '../src/render/surfaces/mcp-uitree.ts';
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
        assert.ok(v2Json.includes('(resets 15:15)'));
        assert.ok(v2Json.includes('(resets 12-02 02:40)'));
        assert.ok(v2Json.includes('(*exec x2, apply_patch)'));
        assert.ok(v2Json.includes('(codebase-design x2, tdd)'));
        assert.ok(v2Json.includes('(*context7, github)'));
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
});
