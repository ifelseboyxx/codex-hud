import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import {
  enforceUiTreeCaps,
  measureUiTree,
  renderMcpUiTree,
  renderPlainStatuslineSummary,
  UITREE_MAX_NODES,
  type UiTreeNode,
} from '../src/render/surfaces/mcp-uitree.ts';
import { assertValidCodexUiTreeJson, renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';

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

void describe('MCP UiTree multi-line layout, attention priority, and cap boundaries', () => {
  void it('renders semantic multi-line rows on v1 (0.172) and v2 (0.174) with active-only priority order', () => {
    const base = createPreviewSessionState();
    const nowSec = Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000);
    const activeState = {
      ...base,
      model: 'GPT-6.2-Sol',
      reasoningEffort: 'xhigh',
      serviceTier: null,
      collaborationMode: 'default' as const,
      cwd: '/work/enterprise-certification',
      git: {
        branch: 'lx/realname_master',
        detached: false,
        dirty: true,
        staged: 0,
        unstaged: 1,
        untracked: 1,
        deleted: 0,
        renamed: 0,
        conflicted: 0,
        stash: 0,
        ahead: 7,
        behind: 0,
      },
      sessionStartedAtMs: PREVIEW_FIXTURE_NOW_MS - 8 * 60 * 1000,
      performance: {
        lastTurnTtftMs: null,
        decodeTokensPerSec: 55.6,
        decodeSampleTokens: null,
        decodeSampleMs: null,
      },
      latestRequestUsage: {
        inputTokens: 139_000,
        cachedInputTokens: 137_610,
        timestampMs: PREVIEW_FIXTURE_NOW_MS - 2_000,
        model: 'GPT-6.2-Sol',
        compactedSincePrev: false,
      },
      previousRequestUsage: null,
      context: {
        usedTokens: 139_000,
        effectiveWindow: 475_000,
        usedPercentage: null,
        compactionCount: 0,
      },
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 32, windowMinutes: 300, resetsAtSec: nowSec + 5_820 },
        secondary: { usedPercent: 16, windowMinutes: 10_080, resetsAtSec: nowSec + 482_400 },
        observedAtMs: PREVIEW_FIXTURE_NOW_MS - 1_000,
        isCrossSessionFallback: false,
      },
      cost: null,
      tools: [
        ...Array.from({ length: 39 }, (_, i) => makeTool(`ex-ok-${i}`, 'exec', 'completed', 10_000 + i * 10)),
        ...Array.from({ length: 6 }, (_, i) => makeTool(`ex-fail-${i}`, 'exec', 'failed', 5_000 + i * 10)),
      ],
      skills: [
        {
          name: 'code-review',
          source: 'explicit' as const,
          invokedCount: 1,
          lastUsedAtMs: PREVIEW_FIXTURE_NOW_MS - 2_000,
        },
      ],
      loadedSkills: ['code-review', ...Array.from({ length: 56 }, (_, i) => `loaded-skill-${i}`)],
      mcps: [],
      loadedMcpServers: ['codex_apps', 'codex_tui', 'codex_hud', 'node_repl', 'cua_repl', 'figma', 'showdoc'],
      agents: [
        {
          threadId: 'ag-1',
          name: 'standards',
          role: 'reviewer',
          model: 'GPT-6.2-Sol',
          reasoningEffort: 'xhigh',
          status: 'running' as const,
          updatedAtMs: PREVIEW_FIXTURE_NOW_MS - 1_000,
        },
        {
          threadId: 'ag-2',
          name: 'spec',
          role: 'reviewer',
          model: 'GPT-6.2-Sol',
          reasoningEffort: 'xhigh',
          status: 'completed' as const,
          updatedAtMs: PREVIEW_FIXTURE_NOW_MS - 3_000,
        },
      ],
    };

    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const expectedLines = [
      '[GPT-6.2-Sol ● xhigh] │ enterprise-certification git:(lx/realname_master !? ↑7) │ ◷ 8m │ 55.6 token/s · Cache 99%',
      'Context ███░░░░░░░ 29% (139k/475k) │ 5h: 68% left (1h37m) | 7d: 84% left (5d14h)',
      '◐ Agents (1/2): ◐ standards, ✓ spec │ ✓ Skills (1): code-review │ ✓ MCPs (2): figma, showdoc',
    ];

    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      const tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...activeState, cliVersion: ver }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      assertValidCodexUiTreeJson(JSON.stringify(tree), { allowV2 });
      if (!allowV2) assertNoNestedRowInsideText(tree);
      assert.deepEqual(renderCodexUiTreeText(tree).split('\n'), expectedLines, `${ver} lines mismatch`);
    }
  });

  void it('collapses idle sessions with built-in-only MCPs to 2 rows and shows mounted external MCPs on row 3', () => {
    const base = createPreviewSessionState();
    const idleState = {
      ...base,
      tools: [makeTool('ex-1', 'exec', 'completed', 2_000)],
      skills: [],
      mcps: [],
      agents: [],
      loadedSkills: Array.from({ length: 57 }, (_, i) => `loaded-skill-${i}`),
      loadedMcpServers: ['codex_apps', 'codex_tui', 'codex_hud', 'node_repl', 'cua_repl'],
    };
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      // Positive control first: external mounted MCPs render on row 3.
      const mountedTree = renderMcpUiTree(
        buildSnapshotViewModel(
          { ...idleState, cliVersion: ver, loadedMcpServers: ['codex_hud', 'codex-hud', 'figma', 'showdoc'] },
          eff,
          PREVIEW_FIXTURE_NOW_MS,
        ),
      );
      assertValidCodexUiTreeJson(JSON.stringify(mountedTree), { allowV2 });
      const mountedLines = renderCodexUiTreeText(mountedTree).split('\n');
      assert.equal(mountedLines.length, 3, `${ver}: mounted external MCPs should render on row 3`);
      assert.equal(mountedLines[2], '✓ MCPs (2): figma, showdoc');

      // Built-in-only MCPs and idle loaded skills collapse cleanly to 2 rows.
      const tree = renderMcpUiTree(
        buildSnapshotViewModel({ ...idleState, cliVersion: ver }, eff, PREVIEW_FIXTURE_NOW_MS),
      );
      assertValidCodexUiTreeJson(JSON.stringify(tree), { allowV2 });
      const lines = renderCodexUiTreeText(tree).split('\n');
      assert.equal(lines.length, 2, `${ver}: idle session should collapse to 2 rows:\n${lines.join('\n')}`);
      assert.equal(lines.join('\n').includes('Skills'), false);
      assert.equal(lines.join('\n').includes('MCPs'), false);
      assert.equal(lines.join('\n').includes('exec'), false);
    }
  });

  void it('ranks running+failing extensions ahead of cleanly running extensions and colors running headers yellow', () => {
    const base = createPreviewSessionState();
    const mixedState = {
      ...base,
      mcps: [
        ...base.mcps,
        {
          id: 'mcp-fail',
          server: 'github',
          tool: 'create_issue',
          status: 'failed' as const,
          startedAtMs: PREVIEW_FIXTURE_NOW_MS - 3_000,
          completedAtMs: PREVIEW_FIXTURE_NOW_MS - 2_500,
          durationMs: 500,
        },
      ],
    };
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const tree = renderMcpUiTree(buildSnapshotViewModel(mixedState, eff, PREVIEW_FIXTURE_NOW_MS));
    const rendered = renderCodexUiTreeText(tree);
    const mcpIdx = rendered.indexOf('◐ MCPs (3) !1:');
    const agentIdx = rendered.indexOf('◐ Agents (1/2):');
    assert.ok(mcpIdx >= 0 && agentIdx >= 0, `expected both MCPs and Agents in:\n${rendered}`);
    assert.ok(mcpIdx < agentIdx, `running+failing MCPs should precede cleanly running Agents:\n${rendered}`);
    assert.ok(
      JSON.stringify(tree).includes('"color":"yellow"},"children":["◐ MCPs (3) !1: "]'),
      'running MCP header should use yellow to match ◐ icon across ANSI and UiTree',
    );
  });

  void it('strips dangling trailing newline leaves when enforceUiTreeCaps truncates at exact node budget', () => {
    const synthetic: UiTreeNode = {
      type: 'text',
      children: [...Array.from({ length: 254 }, () => 'x'), '\n', 'dropped-row'],
    };
    const capped = enforceUiTreeCaps(synthetic);
    assert.ok(capped !== null && typeof capped !== 'string' && capped.type === 'text');
    assert.equal(capped.children[capped.children.length - 1], 'x');
    assert.ok(measureUiTree(capped).nodes <= UITREE_MAX_NODES);
  });

  void it('bounds MCP and agents-preset tool overflow markers (+N) by maxItemsPerLine', () => {
    const base = createPreviewSessionState();
    const defaultEff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const overflowMcps = Array.from({ length: 14 }, (_, i) => `mcp_${String(i + 1).padStart(2, '0')}`);
    const defaultTree = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, mcps: [], loadedMcpServers: overflowMcps }, defaultEff, PREVIEW_FIXTURE_NOW_MS),
    );
    assertValidCodexUiTreeJson(JSON.stringify(defaultTree), { allowV2: false });
    assert.ok(renderCodexUiTreeText(defaultTree).includes('✓ MCPs (14): mcp_01, mcp_02, mcp_03, mcp_04, (+10)'));

    const max12Eff = resolveEffectiveConfig({ ...createDefaultHudConfig('full'), maxItemsPerLine: 12 });
    const max12Tree = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, mcps: [], loadedMcpServers: overflowMcps }, max12Eff, PREVIEW_FIXTURE_NOW_MS),
    );
    assertValidCodexUiTreeJson(JSON.stringify(max12Tree), { allowV2: false });
    assert.ok(renderCodexUiTreeText(max12Tree).includes('mcp_12, (+2)'));

    // Presets without 'activity' (such as 'agents') still forward the 12-item plain summary bound.
    const overflowTools = Array.from({ length: 14 }, (_, i) =>
      makeTool(`ov-${i}`, `tool_${String(i + 1).padStart(2, '0')}`, 'completed', 1_000 + i * 10),
    );
    const agentsEff = resolveEffectiveConfig(createDefaultHudConfig('agents'));
    const agentsSummary = renderPlainStatuslineSummary(
      buildSnapshotViewModel({ ...base, tools: overflowTools }, agentsEff, PREVIEW_FIXTURE_NOW_MS),
    );
    assert.ok(agentsSummary.includes('tool_12'));
    assert.ok(agentsSummary.includes('(+2)'));
  });

  void it('keeps row 2 Context visible as an empty bar before usage arrives so rows never jump on v1 and v2', () => {
    const base = createPreviewSessionState();
    const idleBase = {
      ...base,
      rateLimits: null,
      cost: null,
      tools: [],
      skills: [],
      mcps: [],
      agents: [],
      loadedMcpServers: [],
    };
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));

    for (const [ver, allowV2] of [
      ['0.172.0', false],
      ['0.174.0', true],
    ] as const) {
      const emptyTree = renderMcpUiTree(
        buildSnapshotViewModel(
          {
            ...idleBase,
            cliVersion: ver,
            context: { usedTokens: null, effectiveWindow: null, usedPercentage: null, compactionCount: 0 },
          },
          eff,
          PREVIEW_FIXTURE_NOW_MS,
        ),
      );
      assertValidCodexUiTreeJson(JSON.stringify(emptyTree), { allowV2 });
      const emptyLines = renderCodexUiTreeText(emptyTree).split('\n');
      assert.equal(emptyLines.length, 2, `${ver}: empty Context should keep 2 rows:\n${emptyLines.join('\n')}`);
      assert.equal(emptyLines[1], 'Context ░░░░░░░░░░ 0%');

      const windowTree = renderMcpUiTree(
        buildSnapshotViewModel(
          {
            ...idleBase,
            cliVersion: ver,
            context: { usedTokens: null, effectiveWindow: 512_000, usedPercentage: null, compactionCount: 0 },
          },
          eff,
          PREVIEW_FIXTURE_NOW_MS,
        ),
      );
      assertValidCodexUiTreeJson(JSON.stringify(windowTree), { allowV2 });
      assert.equal(renderCodexUiTreeText(windowTree).split('\n')[1], 'Context ░░░░░░░░░░ 0% (0/512k)');

      const activeTree = renderMcpUiTree(
        buildSnapshotViewModel(
          {
            ...idleBase,
            cliVersion: ver,
            context: { usedTokens: 172_000, effectiveWindow: 512_000, usedPercentage: null, compactionCount: 0 },
          },
          eff,
          PREVIEW_FIXTURE_NOW_MS,
        ),
      );
      assertValidCodexUiTreeJson(JSON.stringify(activeTree), { allowV2 });
      const activeLines = renderCodexUiTreeText(activeTree).split('\n');
      assert.equal(activeLines.length, 2, `${ver}: active Context should stay on 2 rows:\n${activeLines.join('\n')}`);
      assert.equal(activeLines[1], 'Context ███░░░░░░░ 34% (172k/512k)');
    }
  });
});
