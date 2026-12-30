import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { isMainEntry } from '../src/platform/main-entry.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderMcpUiTree, type UiTreeNode } from '../src/render/surfaces/mcp-uitree.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

const COLORS: Record<string, string> = {
  'status-metadata': '#a3acc2',
  cyan: '#8ecbc1',
  green: '#c2cf74',
  blue: '#91b5cd',
  red: '#ed8888',
  yellow: '#ffd279',
  magenta: '#d1a5ce',
  white: '#f4f5f7',
};

function renderSpan(node: UiTreeNode | null): string {
  if (node === null) return '';
  if (typeof node === 'string') return escapeXml(node);
  const children = node.children.map(renderSpan).join(node.type === 'row' ? ' '.repeat(node.props.gap) : '');
  if (node.type !== 'text' || !node.props) return children;
  const fill = COLORS[node.props.color ?? ''];
  const bold = node.props.weight === 'bold';
  return `<tspan${fill ? ` fill="${fill}"` : ''}${bold ? ' font-weight="bold"' : ''}>${children}</tspan>`;
}

export function buildPreviewSvg(): string {
  const now = PREVIEW_FIXTURE_NOW_MS;
  const fixture = createPreviewSessionState();
  const job = { state: 'running', endedAtMs: null, reason: '', action: 'run tests', steps: 12 } as const;
  const state = {
    ...fixture,
    cliVersion: '0.180.0',
    cwd: '/workspace/demo',
    serviceTier: null,
    cost: null,
    performance: { ...fixture.performance, lastTurnTtftMs: null },
    context: { ...fixture.context, compactionCount: 0 },
    agentRuns: [
      {
        closedAtMs: null,
        isDispatcherAlive: true,
        jobs: [
          { ...job, name: 'Gemini', title: 'Review parser', startedAtMs: now - 189000, lastAtMs: now - 8000 },
          { ...job, name: 'Kimi', title: 'Check docs', startedAtMs: now - 137000, lastAtMs: now - 97000 },
        ],
      },
    ],
  };
  const config = resolveEffectiveConfig(createDefaultHudConfig('full'), { termWidth: 110, detectedColorMode: 'none' });
  const tree = renderMcpUiTree(buildSnapshotViewModel(state, config, now));
  if (typeof tree === 'string' || tree?.type !== 'col') throw new Error('Expected a multi-row native footer');
  const lines = tree.children.map((row, i) => `  <text x="22" y="${34 + i * 28}">${renderSpan(row)}</text>`);
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="1120" height="114" viewBox="0 0 1120 114" role="img" aria-label="Codex HUD native footer">',
    '  <rect width="1120" height="114" rx="10" fill="#393e46"/>',
    '  <g font-family="SFMono-Regular, Menlo, Consolas, monospace" font-size="17" fill="#e2e4e7" xml:space="preserve">',
    ...lines,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

if (isMainEntry(import.meta.url)) {
  const outPath = path.join(REPO_ROOT, 'assets', 'preview.svg');
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, buildPreviewSvg(), 'utf8');
  process.stdout.write(`[OK] wrote ${outPath}\n`);
}
