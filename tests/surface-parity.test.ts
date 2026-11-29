import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../src/render/surfaces/ansi-bar.ts';
import { renderInspectorFrame } from '../src/render/surfaces/inspector.ts';
import { renderMarkdownSnapshot } from '../src/render/surfaces/markdown.ts';
import { renderMcpUiTree, type UiTreeNode } from '../src/render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../src/render/surfaces/tmux-bar.ts';

function flattenUiTreeText(node: UiTreeNode | null): string {
  if (node === null) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'badge') return node.children[0];
  if (node.type === 'text' || node.type === 'link') {
    return node.children.map((c) => flattenUiTreeText(c)).join('');
  }
  if (node.type === 'col') {
    return node.children.map((c) => flattenUiTreeText(c)).join('\n');
  }
  const sep = ' '.repeat(Math.max(0, node.props.gap));
  return node.children.map((c) => flattenUiTreeText(c)).join(sep);
}

function assertInOrder(output: string, needles: readonly string[], label: string): void {
  let cursor = -1;
  for (const needle of needles) {
    const idx = output.indexOf(needle);
    assert.ok(idx >= 0, `${label}: missing '${needle}' in:\n${output}`);
    assert.ok(idx > cursor, `${label}: expected '${needle}' after offset ${cursor}, found at ${idx} in:\n${output}`);
    cursor = idx;
  }
}

void describe('PARITY-01: all 5 surfaces render identical numeric metrics and Codex-aligned order from one SnapshotViewModel', () => {
  void it('keeps S1 (MCP UiTree v1 & v2), S2 (ANSI), S3 (tmux), S4 (Inspector), and S5 (Markdown) numerically and order aligned', () => {
    const state = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 112,
      detectedColorMode: 'ansi16',
    });
    const vm = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS);
    const vmV2 = buildSnapshotViewModel({ ...state, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS);

    const s1V1Text = flattenUiTreeText(renderMcpUiTree(vm));
    const s1V2Text = flattenUiTreeText(renderMcpUiTree(vmV2));
    const s2Text = stripAnsi(renderAnsiBar(vm));
    const s2SingleText = stripAnsi(renderAnsiBar(vm, { singleLine: true }));
    const s3Text = renderTmuxBar(vm);
    const s4Text = stripAnsi(renderInspectorFrame(vm));
    const s5 = renderMarkdownSnapshot(vm);

    // Mounted MCP entries must not produce duplicate middle-dot separators ("· ·").
    assert.equal(s2Text.includes('· ·'), false, `duplicate middle-dot in ANSI bar:\n${s2Text}`);

    const requiredNeedles = [
      'gpt-5.3-codex',
      'main +2 ~3 ?1 ^1',
      '34%',
      '162k/475k',
      '5h 76% (resets 15:15)',
      '7d 52% (resets 12-02 02:40)',
      '$0.42',
      '98%',
      '2.5s',
      '52.4',
      'cmp:1',
    ];

    // Old relative countdowns and pace forecasts must not appear anywhere.
    const forbiddenClutter = ['3h15m', '3d14h', '~31%', '~1%', '~0%'];

    for (const [surfaceName, output] of [
      ['S1 mcp-uitree v1', s1V1Text],
      ['S1 mcp-uitree v2', s1V2Text],
      ['S2 ansi-bar', s2Text],
      ['S3 tmux-bar', s3Text],
      ['S4 inspector', s4Text],
      ['S5 markdown', s5.markdown],
    ] as const) {
      for (const needle of requiredNeedles) {
        assert.ok(output.includes(needle), `${surfaceName} missing '${needle}' in:\n${output}`);
      }
      for (const clutter of forbiddenClutter) {
        assert.equal(output.includes(clutter), false, `${surfaceName} still contains '${clutter}' in:\n${output}`);
      }
      assertInOrder(
        output,
        [
          'gpt-5.3-codex',
          'main +2 ~3 ?1 ^1',
          '34%',
          '5h 76% (resets 15:15)',
          '7d 52% (resets 12-02 02:40)',
          '$0.42',
          '98%',
          'cmp:1',
        ],
        surfaceName,
      );
    }

    // Single-line ANSI bar also preserves Codex native backbone order before enhanced telemetry.
    assertInOrder(
      s2SingleText,
      ['gpt-5.3-codex', 'git:main', 'ctx', '5h 76% (resets 15:15)'],
      'S2 ansi-bar --single-line',
    );

    // Local timezone offset propagates identically across all 5 surfaces.
    const vmCst = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS, { utcOffsetMinutes: () => 480 });
    for (const [surfaceName, output] of [
      ['S1 mcp-uitree CST', flattenUiTreeText(renderMcpUiTree(vmCst))],
      ['S2 ansi-bar CST', stripAnsi(renderAnsiBar(vmCst))],
      ['S3 tmux-bar CST', renderTmuxBar(vmCst)],
      ['S4 inspector CST', stripAnsi(renderInspectorFrame(vmCst))],
      ['S5 markdown CST', renderMarkdownSnapshot(vmCst).markdown],
    ] as const) {
      assert.ok(output.includes('5h 76% (resets 23:15)'), `${surfaceName} missing CST 5h reset in:\n${output}`);
      assert.ok(output.includes('7d 52% (resets 12-02 10:40)'), `${surfaceName} missing CST 7d reset in:\n${output}`);
    }

    // S5 contentDigest ignores generatedAtMs wall-clock drift WITHOUT faking quota.
    const vmLater = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS + 60_000);
    const s5Later = renderMarkdownSnapshot(vmLater);
    assert.equal(s5Later.contentDigest, s5.contentDigest);
  });

  void it('keeps failed activity counts, expired quota reset markers, and preset filtering aligned across all 5 surfaces', () => {
    const base = createPreviewSessionState();
    const withFail = {
      ...base,
      tools: [
        ...base.tools,
        {
          id: 't-fail',
          name: 'exec',
          target: 'bad.sh',
          status: 'failed' as const,
          startedAtMs: PREVIEW_FIXTURE_NOW_MS - 100,
          completedAtMs: PREVIEW_FIXTURE_NOW_MS,
          durationMs: 100,
        },
      ],
    };

    // Failed tool count (!1) is visible on S1, S2, and S3.
    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const fullVm = buildSnapshotViewModel(withFail, fullEff, PREVIEW_FIXTURE_NOW_MS);
    assert.ok(flattenUiTreeText(renderMcpUiTree(fullVm)).includes('!1'));
    assert.ok(stripAnsi(renderAnsiBar(fullVm)).includes('!1'));
    assert.ok(renderTmuxBar(fullVm).includes('!1'));

    // Supplement preset preserves git -> quota -> perf -> badges -> activity order.
    const suppEff = resolveEffectiveConfig(createDefaultHudConfig('supplement'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const suppVm = buildSnapshotViewModel(withFail, suppEff, PREVIEW_FIXTURE_NOW_MS);
    for (const [label, output] of [
      ['S1 supplement', flattenUiTreeText(renderMcpUiTree(suppVm))],
      ['S2 supplement', stripAnsi(renderAnsiBar(suppVm))],
      ['S3 supplement', renderTmuxBar(suppVm)],
    ] as const) {
      assertInOrder(
        output,
        ['git:main', '5h 76% (resets 15:15)', '7d 52% (resets 12-02 02:40)', 'cache:98%', '[cmp:1]'],
        label,
      );
      assert.equal(output.includes('gpt-5.3-codex (high'), false);
    }

    // Zen preset hides model/git/perf/badges/activity sections across all 5 surfaces while keeping context + quota.
    const zenEff = resolveEffectiveConfig(createDefaultHudConfig('zen'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const zenVm = buildSnapshotViewModel(withFail, zenEff, PREVIEW_FIXTURE_NOW_MS);
    for (const output of [
      flattenUiTreeText(renderMcpUiTree(zenVm)),
      stripAnsi(renderAnsiBar(zenVm)),
      renderTmuxBar(zenVm),
      stripAnsi(renderInspectorFrame(zenVm)),
      renderMarkdownSnapshot(zenVm).markdown,
    ]) {
      assert.ok(output.includes('34%'));
      assert.ok(output.includes('5h 76% (resets 15:15)'));
      assert.equal(output.includes('gpt-5.3-codex'), false);
      assert.equal(output.includes('98%'), false);
      assert.equal(output.includes('cmp:1'), false);
    }

    // Expired quota window renders '(reset)' identically across all 5 surfaces.
    const expiredState = {
      ...base,
      rateLimits: {
        ...base.rateLimits!,
        primary: { usedPercent: 24, windowMinutes: 300, resetsAtSec: Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000) - 5 },
      },
    };
    const expiredVm = buildSnapshotViewModel(expiredState, zenEff, PREVIEW_FIXTURE_NOW_MS);
    for (const output of [
      flattenUiTreeText(renderMcpUiTree(expiredVm)),
      stripAnsi(renderAnsiBar(expiredVm)),
      renderTmuxBar(expiredVm),
      stripAnsi(renderInspectorFrame(expiredVm)),
      renderMarkdownSnapshot(expiredVm).markdown,
    ]) {
      assert.ok(output.includes('5h 76% (reset)'), `missing expired reset tag in:\n${output}`);
    }

    // Agents preset surfaces agents on S1/S2/S3 even though activity summary line is disabled.
    const agentsEff = resolveEffectiveConfig(createDefaultHudConfig('agents'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const agentsVm = buildSnapshotViewModel(withFail, agentsEff, PREVIEW_FIXTURE_NOW_MS);
    assert.ok(flattenUiTreeText(renderMcpUiTree(agentsVm)).includes('agents:'));
    assert.ok(renderTmuxBar(agentsVm).includes('agents:'));
  });

  void it('keeps S1 MCP v1 and v2 free of idle clutter and duplicate detail rows while aligning counts across surfaces', () => {
    const base = createPreviewSessionState();
    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const s1V1 = flattenUiTreeText(renderMcpUiTree(buildSnapshotViewModel(base, fullEff, PREVIEW_FIXTURE_NOW_MS)));
    const s1V2 = flattenUiTreeText(
      renderMcpUiTree(buildSnapshotViewModel({ ...base, cliVersion: '0.174.0' }, fullEff, PREVIEW_FIXTURE_NOW_MS)),
    );
    const fullVm = buildSnapshotViewModel(base, fullEff, PREVIEW_FIXTURE_NOW_MS);
    const s3 = renderTmuxBar(fullVm);
    const s4 = stripAnsi(renderInspectorFrame(fullVm));
    const s5 = renderMarkdownSnapshot(fullVm).markdown;

    for (const [label, output] of [
      ['S1 v1', s1V1],
      ['S1 v2', s1V2],
    ] as const) {
      assert.ok(output.includes('tools:*1/3 (*exec x2, apply_patch)'), `unexpected ${label} tools:\n${output}`);
      assert.ok(output.includes('skills:2/4 (codebase-design x2, tdd)'), `unexpected ${label} skills:\n${output}`);
      assert.ok(output.includes('mcps:2/3 (*context7, github)'), `unexpected ${label} mcps:\n${output}`);
      assert.equal(output.includes('security-and-hardening'), false, `${label} leaked idle skill:\n${output}`);
      assert.equal(output.includes('sqlite'), false, `${label} leaked idle MCP:\n${output}`);
      assert.equal(output.split('codebase-design').length - 1, 1, `${label} duplicated skill name:\n${output}`);
    }

    assert.ok(s3.includes('skills:2/4'), `missing skills:2/4 in S3:\n${s3}`);
    assert.ok(s3.includes('mcps:2/3'), `missing mcps:2/3 in S3:\n${s3}`);
    assert.ok(s4.includes('Skills (2/4)'), `missing Skills (2/4) in S4:\n${s4}`);
    assert.ok(s4.includes('MCPs (2/3)'), `missing MCPs (2/3) in S4:\n${s4}`);
    assert.ok(s5.includes('## Skills (2/4)'), `missing ## Skills (2/4) in S5:\n${s5}`);
    assert.ok(s5.includes('## MCPs (2/3)'), `missing ## MCPs (2/3) in S5:\n${s5}`);
  });

  void it('inlines invoked names on compact ANSI bar, keeps idle summaries compact, and caps overflow above 12 items', () => {
    const base = createPreviewSessionState();
    const compactEff = resolveEffectiveConfig(createDefaultHudConfig('compact'), {
      termWidth: 180,
      detectedColorMode: 'none',
    });
    const compactS2 = stripAnsi(renderAnsiBar(buildSnapshotViewModel(base, compactEff, PREVIEW_FIXTURE_NOW_MS)));
    assert.ok(compactS2.includes('tools *1/3 (*exec x2, apply_patch)'), `unexpected compact S2 tools:\n${compactS2}`);
    assert.ok(
      compactS2.includes('skills 2/4 (codebase-design x2, tdd)'),
      `unexpected compact S2 skills:\n${compactS2}`,
    );
    assert.ok(compactS2.includes('mcps 2/3 (*context7, github)'), `unexpected compact S2 mcps:\n${compactS2}`);

    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const idleS1 = flattenUiTreeText(
      renderMcpUiTree(buildSnapshotViewModel({ ...base, skills: [], mcps: [] }, fullEff, PREVIEW_FIXTURE_NOW_MS)),
    );
    assert.ok(idleS1.includes('skills:4'), `missing skills:4 in idle S1:\n${idleS1}`);
    assert.ok(idleS1.includes('mcps:3'), `missing mcps:3 in idle S1:\n${idleS1}`);
    assert.equal(idleS1.includes('skills:4 ('), false);
    assert.equal(idleS1.includes('mcps:3 ('), false);

    const manySkills = Array.from({ length: 14 }, (_, idx) => ({
      name: `skill-${String(idx + 1).padStart(2, '0')}`,
      source: 'explicit' as const,
      invokedCount: 1,
      lastUsedAtMs: PREVIEW_FIXTURE_NOW_MS - idx * 1000,
    }));
    const manyS1 = flattenUiTreeText(
      renderMcpUiTree(
        buildSnapshotViewModel({ ...base, skills: manySkills, loadedSkills: [] }, fullEff, PREVIEW_FIXTURE_NOW_MS),
      ),
    );
    assert.ok(manyS1.includes('skills:14/14 ('), `missing 14/14 count:\n${manyS1}`);
    assert.ok(manyS1.includes(', +2)'), `missing +2 overflow guard:\n${manyS1}`);
  });
});
