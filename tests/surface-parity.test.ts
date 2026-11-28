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
  return node.children.map((c) => flattenUiTreeText(c)).join(' ');
}

void describe('PARITY-01: all 5 surfaces render identical numeric metrics from one SnapshotViewModel', () => {
  void it('keeps S1 (MCP UiTree), S2 (ANSI), S3 (tmux), S4 (Inspector), and S5 (Markdown) numerically aligned', () => {
    const state = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'ansi16',
    });
    const vm = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS);

    const s1Text = flattenUiTreeText(renderMcpUiTree(vm));
    const s2Text = stripAnsi(renderAnsiBar(vm));
    const s3Text = renderTmuxBar(vm);
    const s4Text = stripAnsi(renderInspectorFrame(vm));
    const s5 = renderMarkdownSnapshot(vm);

    // Mounted MCP entries must not produce duplicate middle-dot separators ("· ·").
    assert.equal(s2Text.includes('· ·'), false, `duplicate middle-dot in ANSI bar:\n${s2Text}`);

    const requiredNeedles = ['gpt-5.3-codex', '34%', '162k/475k', '5h 76%', '7d 52%', '98%', '2.5s', '52.4', '$0.42'];

    for (const [surfaceName, output] of [
      ['S1 mcp-uitree', s1Text],
      ['S2 ansi-bar', s2Text],
      ['S3 tmux-bar', s3Text],
      ['S4 inspector', s4Text],
      ['S5 markdown', s5.markdown],
    ] as const) {
      for (const needle of requiredNeedles) {
        assert.ok(output.includes(needle), `${surfaceName} missing '${needle}' in:\n${output}`);
      }
    }

    // S5 contentDigest ignores generatedAtMs wall-clock drift WITHOUT faking quota.
    const vmLater = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS + 60_000);
    const s5Later = renderMarkdownSnapshot(vmLater);
    assert.equal(s5Later.contentDigest, s5.contentDigest);
  });

  void it('keeps failed activity counts and preset line/segment filtering aligned across all 5 surfaces', () => {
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

    // Zen preset hides model/git/activity sections across all 5 surfaces while keeping context + quota.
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
      assert.ok(output.includes('5h 76%'));
      assert.equal(output.includes('gpt-5.3-codex'), false);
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
});
