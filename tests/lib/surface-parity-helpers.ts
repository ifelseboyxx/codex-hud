import assert from 'node:assert/strict';

import type { EffectiveConfig } from '../../src/domain/schema.ts';
import type { SessionState } from '../../src/domain/session-state.ts';
import { buildSnapshotViewModel } from '../../src/domain/view-model.ts';
import { stripAnsi } from '../../src/render/ansi.ts';
import { PREVIEW_FIXTURE_NOW_MS } from '../../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../../src/render/surfaces/ansi-bar.ts';
import { renderInspectorFrame } from '../../src/render/surfaces/inspector.ts';
import { renderMarkdownSnapshot } from '../../src/render/surfaces/markdown.ts';
import { renderMcpUiTree } from '../../src/render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../../src/render/surfaces/tmux-bar.ts';
import { renderCodexUiTreeText } from './codex-uitree-validator.ts';

export function assertInOrder(output: string, needles: readonly string[], label: string): void {
  let cursor = -1;
  for (const needle of needles) {
    const idx = output.indexOf(needle);
    assert.ok(idx >= 0, `${label}: missing '${needle}' in:\n${output}`);
    assert.ok(idx > cursor, `${label}: expected '${needle}' after offset ${cursor}, found at ${idx} in:\n${output}`);
    cursor = idx;
  }
}

export function renderFiveSurfaces(state: SessionState, eff: EffectiveConfig): Array<[string, string]> {
  const vm = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS);
  const vmV2 = buildSnapshotViewModel({ ...state, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS);
  return [
    ['S1 v1', renderCodexUiTreeText(renderMcpUiTree(vm))],
    ['S1 v2', renderCodexUiTreeText(renderMcpUiTree(vmV2))],
    ['S2', stripAnsi(renderAnsiBar(vm))],
    ['S3', renderTmuxBar(vm)],
    ['S4', stripAnsi(renderInspectorFrame(vm))],
    ['S5', renderMarkdownSnapshot(vm).markdown.replaceAll('\\', '')],
  ];
}
