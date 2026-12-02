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
  type UiTreeNode,
} from '../src/render/surfaces/mcp-uitree.ts';
import { assertValidCodexUiTreeJson, renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';

function assertNoZeroGapRow(node: UiTreeNode | null): void {
  if (node === null || typeof node === 'string' || node.type === 'badge') return;
  if (node.type === 'row') {
    assert.ok(node.props.gap > 0, 'UiTree row must use gap >= 1; compound inline capsules must use nested text nodes');
  }
  for (const child of node.children) assertNoZeroGapRow(child);
}

function assertNoNestedRowInsideText(node: UiTreeNode | null, insideText: boolean = false): void {
  if (node === null || typeof node === 'string' || node.type === 'badge') return;
  if (node.type === 'row') {
    assert.equal(insideText, false, 'v1 multi-line text root must not nest row nodes (breaks PreparedText lines)');
  }
  const nextInsideText = insideText || node.type === 'text' || node.type === 'link';
  for (const child of node.children) assertNoNestedRowInsideText(child, nextInsideText);
}

function makeTool(id: string, name: string, status: 'running' | 'completed' | 'failed', offsetMs: number) {
  return {
    id,
    name,
    target: null,
    status,
    startedAtMs: PREVIEW_FIXTURE_NOW_MS - offsetMs,
    completedAtMs: status === 'running' ? null : PREVIEW_FIXTURE_NOW_MS - offsetMs + 100,
    durationMs: status === 'running' ? null : 100,
  };
}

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
      assertNoZeroGapRow(v1Tree);

      const v2Tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...base, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      const v2Json = JSON.stringify(v2Tree);
      assertValidCodexUiTreeJson(v2Json, { allowV2: true });
      assertNoZeroGapRow(v2Tree);
      if (preset === 'full') {
        assert.ok(v2Json.includes('"type":"badge"'));
        assert.ok(v2Json.includes('"type":"col"'));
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
      assertNoNestedRowInsideText(v1Tree);
      assert.ok(
        renderCodexUiTreeText(v1Tree).split('\n').length <= 4,
        `${preset} v1 exceeded Codex 4-row footer ceiling`,
      );
      assert.ok(
        renderCodexUiTreeText(v2Tree).split('\n').length <= 4,
        `${preset} v2 exceeded Codex 4-row footer ceiling`,
      );
      // Multi-row v2 col must lock child rows to nowrap so narrow terminals cannot physically overflow 4 rows.
      if (v2Tree !== null && typeof v2Tree !== 'string' && v2Tree.type === 'col') {
        for (const child of v2Tree.children) {
          assert.ok(
            child !== null && typeof child !== 'string' && child.type === 'row' && child.props.wrap === 'nowrap',
            `${preset} v2 col child row must use wrap:'nowrap' to preserve 4-row physical budget`,
          );
        }
      }
      if (preset === 'zen') {
        assert.ok(
          v2Tree !== null && typeof v2Tree !== 'string' && v2Tree.type === 'row' && v2Tree.props.wrap === 'wrap',
          'single-row zen v2 should keep wrap:"wrap"',
        );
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

  void it('keeps high-load 12-item full-badge UiTree well within 256 nodes across full and agents presets', () => {
    const base = createPreviewSessionState();
    const nowSec = Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000);
    const stressSkills = Array.from({ length: 12 }, (_, idx) => ({
      name: `skill_${String(idx + 1).padStart(2, '0')}`,
      source: 'explicit' as const,
      invokedCount: 1,
      lastUsedAtMs: PREVIEW_FIXTURE_NOW_MS - idx * 1000,
    }));
    const stressMcps = Array.from({ length: 12 }, (_, idx) => `mcp_${String(idx + 1).padStart(2, '0')}`);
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
      skills: stressSkills,
      mcps: [],
      loadedMcpServers: stressMcps,
    };

    const fullEff = resolveEffectiveConfig({ ...createDefaultHudConfig('full'), maxItemsPerLine: 12 });
    const agentsEff = resolveEffectiveConfig({ ...createDefaultHudConfig('agents'), maxItemsPerLine: 12 });
    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      const fullTree = renderMcpUiTree(
        buildSnapshotViewModel({ ...stressState, cliVersion: ver }, fullEff, PREVIEW_FIXTURE_NOW_MS),
      );
      const fullJson = JSON.stringify(fullTree);
      assertValidCodexUiTreeJson(fullJson, { allowV2 });
      const fullStats = measureUiTree(fullTree);
      assert.ok(fullStats.nodes <= UITREE_MAX_NODES, `${ver} full exceeded node cap: ${fullStats.nodes}`);
      assert.ok(fullJson.includes('skill_12'), `${ver} clipped 12th skill`);
      assert.ok(fullJson.includes('mcp_12'), `${ver} clipped 12th MCP`);
      assert.ok(fullJson.includes('Agents ('), `${ver} clipped trailing Agents at ${fullStats.nodes} nodes`);

      const agentsTree = renderMcpUiTree(
        buildSnapshotViewModel({ ...stressState, cliVersion: ver }, agentsEff, PREVIEW_FIXTURE_NOW_MS),
      );
      const agentsJson = JSON.stringify(agentsTree);
      assertValidCodexUiTreeJson(agentsJson, { allowV2 });
      const agentsStats = measureUiTree(agentsTree);
      assert.ok(agentsStats.nodes <= UITREE_MAX_NODES, `${ver} agents exceeded node cap: ${agentsStats.nodes}`);
      assert.ok(agentsJson.includes('tool_12'), `${ver} clipped 12th tool in agents preset`);
      assert.ok(agentsJson.includes('(!1)'), `${ver} dropped mixed failure count on tool_01/tool_02`);
    }
  });

  void it('preserves exact inter-span spacing under Codex ui_tree InlineText trimming rules (v1 & v2)', () => {
    const base = createPreviewSessionState();
    const nowSec = Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000);
    const state = {
      ...base,
      model: 'GPT-6.2-Sol',
      reasoningEffort: 'high',
      serviceTier: null,
      collaborationMode: 'default' as const,
      cwd: '/workspace/codex-hud',
      git: {
        branch: 'main',
        detached: false,
        dirty: false,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        deleted: 0,
        renamed: 0,
        conflicted: 0,
        stash: 0,
        ahead: 0,
        behind: 0,
      },
      sessionStartedAtMs: PREVIEW_FIXTURE_NOW_MS - 65_000,
      performance: {
        lastTurnTtftMs: 2_300,
        decodeTokensPerSec: 50.4,
        decodeSampleTokens: 252,
        decodeSampleMs: 5_000,
      },
      latestRequestUsage: {
        inputTokens: 42_000,
        cachedInputTokens: 39_900,
        timestampMs: PREVIEW_FIXTURE_NOW_MS - 2_000,
        model: 'GPT-6.2-Sol',
        compactedSincePrev: false,
      },
      previousRequestUsage: null,
      context: {
        usedTokens: 42_000,
        effectiveWindow: 475_000,
        usedPercentage: null,
        compactionCount: 0,
      },
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 1, windowMinutes: 300, resetsAtSec: nowSec + 11_520 },
        secondary: { usedPercent: 97, windowMinutes: 10_080, resetsAtSec: nowSec + 280_800 },
        observedAtMs: PREVIEW_FIXTURE_NOW_MS - 1_000,
        isCrossSessionFallback: false,
      },
      cost: { totalCostUsd: 0.42, totalCredits: null },
      tools: [
        ...Array.from({ length: 7 }, (_, i) => makeTool(`exec-ok-${i}`, 'exec', 'completed', 10_000 + i * 100)),
        ...Array.from({ length: 2 }, (_, i) => makeTool(`exec-fail-${i}`, 'exec', 'failed', 5_000 + i * 100)),
        makeTool('web-1', 'web.search', 'completed', 3_000),
      ],
      skills: [
        {
          name: 'ask-matt',
          source: 'explicit' as const,
          invokedCount: 1,
          lastUsedAtMs: PREVIEW_FIXTURE_NOW_MS - 2_000,
        },
      ],
      loadedSkills: ['ask-matt', ...Array.from({ length: 38 }, (_, i) => `skill-${i}`)],
      mcps: [],
      loadedMcpServers: ['codex_apps', 'codex_hud', 'codex_tui', 'node_repl', 'cua_repl', 'chrome_devtools', 'figma'],
      agents: [],
    };
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));

    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      const tree = renderMcpUiTree(buildSnapshotViewModel({ ...state, cliVersion: ver }, eff, PREVIEW_FIXTURE_NOW_MS));
      assertValidCodexUiTreeJson(JSON.stringify(tree), { allowV2 });
      const rendered = renderCodexUiTreeText(tree);
      for (const expected of [
        '[GPT-6.2-Sol ◕ high]',
        'codex-hud git:(main)',
        '◷ 1m',
        '50.4 token/s · TTFT 2.3s · Cache 95%',
        'Context █░░░░░░░░░ 9% (42k/475k)',
        '5h: 99% left (3h12m) | 7d: 3% left (3d6h · ~0% 2h47m)',
        'cost $0.42',
        '✓ Skills (1): ask-matt │ ✓ MCPs (2): chrome_devtools, figma',
      ]) {
        assert.ok(rendered.includes(expected), `${ver}: expected '${expected}' in Codex-rendered text:\n${rendered}`);
      }
      assert.equal(rendered.split('\n').length, 3, `${ver}: expected compact 3-row footer:\n${rendered}`);
      assert.equal(rendered.includes('exec'), false, `${ver}: built-in tools should not clutter default row 3`);
      assert.equal(rendered.includes('web.search'), false, `${ver}: built-in tools should not clutter default row 3`);
      assert.equal(rendered.includes('codex_apps'), false, `${ver}: built-in Codex MCP should stay hidden`);
      assert.equal(rendered.includes('codex_hud'), false, `${ver}: self HUD MCP should stay hidden`);
      assert.equal(rendered.includes('1/39'), false, `${ver}: total loaded skill denominator should stay hidden`);
    }
  });

  void it('reproduces Codex CLI row({ gap: 0 }) whitespace trimming and drains nested inline text once', () => {
    assert.equal(
      renderCodexUiTreeText({
        type: 'row',
        props: { gap: 0, wrap: 'nowrap' },
        children: [
          { type: 'text', children: ['GPT-6.2-Sol'] },
          { type: 'text', children: [' ◕ high'] },
        ],
      }),
      'GPT-6.2-Sol◕ high',
    );

    assert.equal(
      renderCodexUiTreeText({
        type: 'text',
        children: ['before', { type: 'row', props: { gap: 1 }, children: ['middle'] }, 'after'],
      }),
      'beforemiddleafter',
    );
    assert.equal(
      renderCodexUiTreeText({
        type: 'link',
        props: { href: 'https://example.com' },
        children: ['pre', { type: 'row', props: { gap: 1 }, children: ['mid'] }, 'post'],
      }),
      'premidpost',
    );
  });
});
