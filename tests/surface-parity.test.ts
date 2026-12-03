import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../src/render/surfaces/ansi-bar.ts';
import { renderInspectorFrame } from '../src/render/surfaces/inspector.ts';
import { renderMarkdownSnapshot } from '../src/render/surfaces/markdown.ts';
import { renderMcpUiTree } from '../src/render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../src/render/surfaces/tmux-bar.ts';
import { renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';
import { assertInOrder, renderFiveSurfaces } from './lib/surface-parity-helpers.ts';

void describe('PARITY-01: all 5 surfaces render identical numeric metrics and agy-hud-aligned layout from one SnapshotViewModel', () => {
  void it('keeps S1 (MCP UiTree v1 & v2), S2 (ANSI), S3 (tmux), S4 (Inspector), and S5 (Markdown) numerically and order aligned', () => {
    const state = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'ansi16',
    });
    const vm = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS);
    const vmV2 = buildSnapshotViewModel({ ...state, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS);

    const s1V1Text = renderCodexUiTreeText(renderMcpUiTree(vm));
    const s1V2Text = renderCodexUiTreeText(renderMcpUiTree(vmV2));
    const s2Text = stripAnsi(renderAnsiBar(vm));
    const s2SingleText = stripAnsi(renderAnsiBar(vm, { singleLine: true }));
    const s3Text = renderTmuxBar(vm);
    const s4Text = stripAnsi(renderInspectorFrame(vm));
    const s5 = renderMarkdownSnapshot(vm);

    assert.equal(s2Text.includes('· ·'), false, `duplicate middle-dot in ANSI bar:\n${s2Text}`);

    const requiredNeedles = [
      '[gpt-5.3-codex ◕ high · Fast]',
      'codex-hud git:(main ↑1) 6f +503 -149',
      '◷ 15m',
      '52.4 token/s',
      '2.5s',
      '98%',
      'cmp:1',
      '███░░░░░░░ 34% (162k/475k)',
      '5h: 76% left (3h15m)',
      '7d: 42% left (4d7h · ~0% 1d23h)',
      '$0.42',
    ];

    for (const [surfaceName, output] of [
      ['S1 mcp-uitree v1', s1V1Text],
      ['S1 mcp-uitree v2', s1V2Text],
      ['S2 ansi-bar', s2Text],
      ['S3 tmux-bar', s3Text],
      ['S4 inspector', s4Text],
      ['S5 markdown', s5.markdown],
    ] as const) {
      // Markdown escapes ~, [, ], (, ), ! so normalize escapes before parity checks.
      const normalized = surfaceName === 'S5 markdown' ? output.replaceAll('\\', '') : output;
      for (const needle of requiredNeedles) {
        assert.ok(normalized.includes(needle), `${surfaceName} missing '${needle}' in:\n${output}`);
      }
      assertInOrder(
        normalized,
        [
          '[gpt-5.3-codex ◕ high · Fast]',
          'codex-hud git:(main ↑1) 6f +503 -149',
          '◷ 15m',
          '52.4 token/s',
          '2.5s',
          '98%',
          'cmp:1',
          '███░░░░░░░ 34% (162k/475k)',
          '5h: 76% left (3h15m)',
          '7d: 42% left (4d7h · ~0% 1d23h)',
          '$0.42',
        ],
        surfaceName,
      );
    }

    const wideEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 220,
      detectedColorMode: 'ansi16',
    });
    const wideSingleText = stripAnsi(
      renderAnsiBar(buildSnapshotViewModel(state, wideEff, PREVIEW_FIXTURE_NOW_MS), { singleLine: true }),
    );
    assertInOrder(
      wideSingleText,
      [
        '[gpt-5.3-codex ◕ high · Fast]',
        'codex-hud git:(main ↑1) 6f +503 -149',
        '◷ 15m',
        '52.4 token/s',
        'Context ███░░░░░░░ 34%',
        '5h: 76% left (3h15m)',
      ],
      'S2 ansi-bar --single-line',
    );
    assert.ok(s2SingleText.includes('[gpt-5.3-codex ◕ high · Fast]'));

    // S5 contentDigest ignores wall-clock drift on generatedAtMs and elapsedSeconds WITHOUT faking quota.
    const vmLater = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS + 60_000);
    const s5Later = renderMarkdownSnapshot(vmLater);
    assert.equal(s5Later.contentDigest, s5.contentDigest);
  });

  void it('omits Git line counts in narrow layouts while keeping changed file count across all five surfaces', () => {
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 75,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(createPreviewSessionState(), eff)) {
      assert.ok(output.includes('git:(main) 6f'), `${label}: missing narrow Git file count in:\n${output}`);
      assert.doesNotMatch(output, /\+503|-149/, label);
    }
  });

  void it('keeps Git line counts intact when the ANSI identity row is clipped', () => {
    const state = createPreviewSessionState();
    assert.ok(state.git);
    const longBranch = { ...state, git: { ...state.git, branch: 'feature/full-branch-name' } };
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 88,
      detectedColorMode: 'none',
    });
    const output = renderAnsiBar(buildSnapshotViewModel(longBranch, eff, PREVIEW_FIXTURE_NOW_MS));
    assert.ok(output.includes('git:(feature/full-branch-name ↑1) 6f'));
    assert.doesNotMatch(output, /\+50|-1…/);
  });

  void it('keeps failed activity counts, expired/full quota markers, and preset filtering aligned across all 5 surfaces', () => {
    const base = createPreviewSessionState();
    const withFail = {
      ...base,
      mcps: [
        ...base.mcps,
        {
          id: 'mcp-fail',
          server: 'github',
          tool: 'create_issue',
          status: 'failed' as const,
          startedAtMs: PREVIEW_FIXTURE_NOW_MS - 300,
          completedAtMs: PREVIEW_FIXTURE_NOW_MS - 200,
          durationMs: 100,
        },
      ],
      tools: [
        ...base.tools,
        {
          id: 't-fail',
          name: 'read_file',
          target: 'bad.ts',
          status: 'failed' as const,
          startedAtMs: PREVIEW_FIXTURE_NOW_MS - 100,
          completedAtMs: PREVIEW_FIXTURE_NOW_MS,
          durationMs: 100,
        },
        {
          id: 't-exec-fail',
          name: 'exec',
          target: 'fail.sh',
          status: 'failed' as const,
          startedAtMs: PREVIEW_FIXTURE_NOW_MS - 500,
          completedAtMs: PREVIEW_FIXTURE_NOW_MS - 400,
          durationMs: 100,
        },
      ],
    };

    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 180,
      detectedColorMode: 'none',
    });
    const compactEff = resolveEffectiveConfig(createDefaultHudConfig('compact'), {
      termWidth: 180,
      detectedColorMode: 'none',
    });
    const fullVm = buildSnapshotViewModel(withFail, fullEff, PREVIEW_FIXTURE_NOW_MS);
    const compactVm = buildSnapshotViewModel(withFail, compactEff, PREVIEW_FIXTURE_NOW_MS);
    assert.ok(
      renderCodexUiTreeText(renderMcpUiTree(fullVm)).includes('◐ MCPs (3) !1: ◐ context7, ✗ github ×2, sqlite'),
    );
    assert.equal(renderCodexUiTreeText(renderMcpUiTree(fullVm)).includes('exec ×'), false);
    assert.ok(stripAnsi(renderAnsiBar(compactVm)).includes('◐ MCPs (3) !1: ◐ context7, ✗ github ×2, sqlite'));
    assert.ok(stripAnsi(renderAnsiBar(fullVm)).includes('◐ MCPs (3) !1'));
    assert.ok(stripAnsi(renderAnsiBar(fullVm)).includes('✗ read_file(bad.ts)'));
    assert.ok(renderTmuxBar(fullVm).includes('◐ MCPs (3) !1'));
    assert.equal(renderTmuxBar(fullVm).includes('exec ×'), false);
    assert.ok(stripAnsi(renderInspectorFrame(fullVm)).includes('fails:1'));
    assert.ok(renderMarkdownSnapshot(fullVm).markdown.includes('fails: 1'));

    // Supplement preset preserves dir+git -> duration -> perf -> badges -> quota order and omits model/context.
    const suppEff = resolveEffectiveConfig(createDefaultHudConfig('supplement'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    const suppVm = buildSnapshotViewModel(withFail, suppEff, PREVIEW_FIXTURE_NOW_MS);
    for (const [label, output] of [
      ['S1 supplement', renderCodexUiTreeText(renderMcpUiTree(suppVm))],
      ['S2 supplement', stripAnsi(renderAnsiBar(suppVm))],
      ['S3 supplement', renderTmuxBar(suppVm)],
    ] as const) {
      assertInOrder(
        output,
        [
          'codex-hud git:(main ↑1) 6f +503 -149',
          '◷ 15m',
          '52.4 token/s',
          'TTFT 2.5s',
          'Cache 98%',
          '[cmp:1]',
          '5h: 76% left (3h15m)',
        ],
        label,
      );
      assert.equal(output.includes('[gpt-5.3-codex'), false);
      assert.equal(output.includes('Context '), false);
    }

    // Zen preset hides model/git/duration/perf/badges/activity sections across all 5 surfaces while keeping Context + Quota.
    const zenEff = resolveEffectiveConfig(createDefaultHudConfig('zen'), {
      termWidth: 140,
      detectedColorMode: 'none',
    });
    const zenVm = buildSnapshotViewModel(withFail, zenEff, PREVIEW_FIXTURE_NOW_MS);
    for (const output of [
      renderCodexUiTreeText(renderMcpUiTree(zenVm)),
      stripAnsi(renderAnsiBar(zenVm)),
      renderTmuxBar(zenVm),
      stripAnsi(renderInspectorFrame(zenVm)),
      renderMarkdownSnapshot(zenVm).markdown.replaceAll('\\', ''),
    ]) {
      assert.ok(output.includes('34%'));
      assert.ok(output.includes('5h: 76% left (3h15m)'));
      assert.equal(output.includes('gpt-5.3-codex'), false);
      assert.equal(output.includes('52.4 token/s'), false);
      assert.equal(output.includes('cmp:1'), false);
    }

    // Expired quota window renders '(reset)' and 100% full window omits parentheses across all 5 surfaces.
    const edgeQuotaState = {
      ...base,
      rateLimits: {
        ...base.rateLimits!,
        primary: { usedPercent: 24, windowMinutes: 300, resetsAtSec: Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000) - 5 },
        secondary: {
          usedPercent: 0,
          windowMinutes: 10_080,
          resetsAtSec: Math.floor(PREVIEW_FIXTURE_NOW_MS / 1000) + 500_000,
        },
      },
    };
    const edgeVm = buildSnapshotViewModel(edgeQuotaState, zenEff, PREVIEW_FIXTURE_NOW_MS);
    for (const output of [
      renderCodexUiTreeText(renderMcpUiTree(edgeVm)),
      stripAnsi(renderAnsiBar(edgeVm)),
      renderTmuxBar(edgeVm),
      stripAnsi(renderInspectorFrame(edgeVm)),
      renderMarkdownSnapshot(edgeVm).markdown.replaceAll('\\', ''),
    ]) {
      assert.ok(output.includes('5h: 76% left (reset)'), `missing expired reset tag in:\n${output}`);
      assert.ok(output.includes('7d: 100% left'), `missing full 100% left in:\n${output}`);
      assert.equal(
        output.includes('7d: 100% left ('),
        false,
        `unexpected reset parens for 100% full window:\n${output}`,
      );
    }

    // Agents preset surfaces agents and aggregated tool frequencies consistently on S1 and S3.
    const agentsEff = resolveEffectiveConfig(createDefaultHudConfig('agents'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    const agentsVm = buildSnapshotViewModel(withFail, agentsEff, PREVIEW_FIXTURE_NOW_MS);
    const agentsS1 = renderCodexUiTreeText(renderMcpUiTree(agentsVm));
    const agentsS3 = renderTmuxBar(agentsVm);
    assert.ok(agentsS1.includes('Agents:'));
    assert.ok(agentsS1.includes('◐ exec ×3 (!1)'), `expected aggregated tool frequency in S1 agents:\n${agentsS1}`);
    assert.equal(agentsS1.split('exec').length - 1, 1, `duplicate exec in S1 agents:\n${agentsS1}`);
    assert.ok(agentsS1.includes('✗ github ×2 (!1)'), `expected MCP fail count in S1 agents:\n${agentsS1}`);
    assert.ok(agentsS1.includes('○ sqlite'), `expected mounted MCP symbol in S1 agents:\n${agentsS1}`);
    assert.ok(agentsS3.includes('Agents ('));
    assert.ok(agentsS3.includes('◐ exec ×3 (!1)'));
  });

  void it('renders S1 MCP v1 and v2 on 3 semantic rows with mounted external MCPs while S4/S5 retain full inventory', () => {
    const base = createPreviewSessionState();
    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    const s1V1 = renderCodexUiTreeText(renderMcpUiTree(buildSnapshotViewModel(base, fullEff, PREVIEW_FIXTURE_NOW_MS)));
    const s1V2 = renderCodexUiTreeText(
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
      assert.equal(output.split('\n').length, 3, `${label} should render 3 structured rows:\n${output}`);
      assert.equal(output.includes('exec ×'), false, `${label} leaked built-in tools:\n${output}`);
      assert.ok(
        output.includes(
          '◐ MCPs (3): ◐ context7, github, sqlite │ ◐ Agents (1/2): ◐ security_audit, ✓ test_runner │ ✓ Skills (2): codebase-design ×2, tdd',
        ),
        `unexpected ${label} priority-ordered extension row:\n${output}`,
      );
      assert.equal(output.includes('security-and-hardening'), false, `${label} leaked idle skill:\n${output}`);
      assert.equal(output.split('codebase-design').length - 1, 1, `${label} duplicated skill name:\n${output}`);
    }

    assert.ok(stripAnsi(renderAnsiBar(fullVm)).includes('◐ MCPs (3) │ ◐ Agents (1/2) │ ✓ Skills (2)'));
    assert.ok(s3.includes('◐ Agents (1/2)'), `missing ◐ Agents (1/2) in S3:\n${s3}`);
    assert.ok(s3.includes('◐ MCPs (3)'), `missing ◐ MCPs (3) in S3:\n${s3}`);
    assert.ok(s3.includes('✓ Skills (2)'), `missing ✓ Skills (2) in S3:\n${s3}`);
    // S4 Inspector and S5 Markdown keep full invoked/loaded inventory.
    assert.ok(s4.includes('Skills (2/4)'), `missing Skills (2/4) in S4:\n${s4}`);
    assert.ok(s4.includes('MCPs (2/3)'), `missing MCPs (2/3) in S4:\n${s4}`);
    assert.ok(s5.includes('## Skills (2/4)'), `missing ## Skills (2/4) in S5:\n${s5}`);
    assert.ok(s5.includes('## MCPs (2/3)'), `missing ## MCPs (2/3) in S5:\n${s5}`);
  });

  void it('keeps compact ANSI bar to 3 rows aligned with S1, hides built-in-only MCPs, and bounds overflow by maxItemsPerLine', () => {
    const base = createPreviewSessionState();
    const compactEff = resolveEffectiveConfig(createDefaultHudConfig('compact'), {
      termWidth: 200,
      detectedColorMode: 'none',
    });
    const compactS2 = stripAnsi(renderAnsiBar(buildSnapshotViewModel(base, compactEff, PREVIEW_FIXTURE_NOW_MS)));
    const compactLines = compactS2.split('\n');
    assert.equal(compactLines.length, 3, `compact S2 should stay on 3 rows like S1:\n${compactS2}`);
    assert.ok(
      compactLines[2]?.includes(
        '◐ MCPs (3): ◐ context7, github, sqlite │ ◐ Agents (1/2): ◐ security_audit, ✓ test_runner │ ✓ Skills (2): codebase-design ×2, tdd',
      ),
      `unexpected compact S2 extensions:\n${compactS2}`,
    );

    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    const idleState = { ...base, skills: [], mcps: [], loadedMcpServers: ['codex_apps', 'codex_hud', 'codex_tui'] };
    const idleVm = buildSnapshotViewModel(idleState, fullEff, PREVIEW_FIXTURE_NOW_MS);
    const idleS1 = renderCodexUiTreeText(renderMcpUiTree(idleVm));
    const idleS3 = renderTmuxBar(idleVm);
    assert.equal(idleS1.includes('Skills'), false, `idle loaded skills leaked into S1:\n${idleS1}`);
    assert.equal(idleS1.includes('MCPs'), false, `built-in MCPs leaked into S1:\n${idleS1}`);
    assert.equal(idleS3.includes('Skills'), false, `idle loaded skills leaked into S3:\n${idleS3}`);
    assert.equal(idleS3.includes('MCPs'), false, `built-in MCPs leaked into S3:\n${idleS3}`);

    const manySkills = Array.from({ length: 14 }, (_, idx) => ({
      name: `skill-${String(idx + 1).padStart(2, '0')}`,
      source: 'explicit' as const,
      invokedCount: 1,
      lastUsedAtMs: PREVIEW_FIXTURE_NOW_MS - idx * 1000,
    }));
    const manyS1 = renderCodexUiTreeText(
      renderMcpUiTree(
        buildSnapshotViewModel({ ...base, skills: manySkills, loadedSkills: [] }, fullEff, PREVIEW_FIXTURE_NOW_MS),
      ),
    );
    assert.ok(manyS1.includes('✓ Skills (14): '), `missing active count Skills (14):\n${manyS1}`);
    assert.ok(manyS1.includes('(+10)'), `missing +10 overflow cap for maxItemsPerLine=4:\n${manyS1}`);
    assert.equal(manyS1.includes('skill-05'), false, `5th skill leaked past maxItemsPerLine=4:\n${manyS1}`);
  });

  void it('keeps Context visible as an empty 0% bar before tokens or window arrive across all 5 surfaces and narrow S2', () => {
    const emptyCtxState = {
      ...createPreviewSessionState(),
      context: { usedTokens: null, effectiveWindow: null, usedPercentage: null, compactionCount: 0 },
    };
    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(emptyCtxState, fullEff)) {
      assert.ok(output.includes('░░░░░░░░░░ 0%'), `${label}: expected empty Context bar in:\n${output}`);
      assert.equal(output.includes('0/'), false, `${label}: unexpected denominator when window is unknown:\n${output}`);
    }

    const narrowEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 60,
      detectedColorMode: 'none',
    });
    const narrowS2 = stripAnsi(renderAnsiBar(buildSnapshotViewModel(emptyCtxState, narrowEff, PREVIEW_FIXTURE_NOW_MS)));
    assert.ok(narrowS2.includes('Context 0%'), `narrow S2 should keep empty Context visible:\n${narrowS2}`);
  });

  void it('renders identical muted empty budget bars for null vs explicit 0 usedTokens while highlighting active usage', () => {
    const base = createPreviewSessionState();
    const colorEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'ansi16',
    });
    const nullTokensState = {
      ...base,
      context: { usedTokens: null, effectiveWindow: 512_000, usedPercentage: null, compactionCount: 0 },
    };
    const zeroTokensState = {
      ...base,
      context: { usedTokens: 0, effectiveWindow: 512_000, usedPercentage: null, compactionCount: 0 },
    };
    const activeState = {
      ...base,
      context: { usedTokens: 172_000, effectiveWindow: 512_000, usedPercentage: null, compactionCount: 0 },
    };

    for (const [label, output] of renderFiveSurfaces(nullTokensState, colorEff)) {
      assert.ok(output.includes('░░░░░░░░░░ 0% (0/512k)'), `${label}: expected empty budget bar in:\n${output}`);
    }
    const nullVm = buildSnapshotViewModel(nullTokensState, colorEff, PREVIEW_FIXTURE_NOW_MS);
    const zeroVm = buildSnapshotViewModel(zeroTokensState, colorEff, PREVIEW_FIXTURE_NOW_MS);
    const activeVm = buildSnapshotViewModel(activeState, colorEff, PREVIEW_FIXTURE_NOW_MS);

    assert.deepEqual(renderMcpUiTree(zeroVm), renderMcpUiTree(nullVm));
    assert.equal(renderAnsiBar(zeroVm), renderAnsiBar(nullVm));
    assert.equal(renderTmuxBar(zeroVm), renderTmuxBar(nullVm));
    assert.notEqual(renderAnsiBar(activeVm), renderAnsiBar(zeroVm));
    assert.ok(renderTmuxBar(activeVm).includes('#[fg=cyan]Context ███░░░░░░░ 34% (172k/512k)#[default]'));
  });

  void it('shows honest -- percentage when positive tokens exist without an effective window across all 5 surfaces', () => {
    const tokensOnlyState = {
      ...createPreviewSessionState(),
      context: { usedTokens: 172_000, effectiveWindow: null, usedPercentage: null, compactionCount: 0 },
    };
    const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(tokensOnlyState, fullEff)) {
      assert.ok(output.includes('░░░░░░░░░░ -- (172k)'), `${label}: expected tokens-only empty bar in:\n${output}`);
    }
  });

  void it('still omits Context across all 5 surfaces when disabled by the supplement preset', () => {
    const emptyCtxState = {
      ...createPreviewSessionState(),
      context: { usedTokens: null, effectiveWindow: null, usedPercentage: null, compactionCount: 0 },
    };
    const suppEff = resolveEffectiveConfig(createDefaultHudConfig('supplement'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(emptyCtxState, suppEff)) {
      assert.equal(output.includes('Context'), false, `${label}: disabled context segment leaked:\n${output}`);
    }
  });
});
