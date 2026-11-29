import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { isMainEntry } from '../src/platform/main-entry.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../src/render/surfaces/ansi-bar.ts';
import { renderTmuxBar } from '../src/render/surfaces/tmux-bar.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function colorForLine(idx: number, line: string): string {
  if (line.startsWith('$ ')) return '#38bdf8';
  if (line.startsWith('[')) return '#94a3b8';
  if (idx === 1) return '#38bdf8';
  if (line.startsWith('ctx ')) return '#4ade80';
  if (line.startsWith('cache:') || line.startsWith('ttft:') || line.startsWith('tps:')) return '#fbbf24';
  if (line.startsWith('act ')) return '#cbd5e1';
  if (line.startsWith('tools ')) return '#e2e8f0';
  if (line.startsWith('skills ')) return '#86efac';
  if (line.startsWith('mcps ')) return '#c084fc';
  if (line.startsWith('agents ')) return '#93c5fd';
  return '#e2e8f0';
}

export function buildPreviewSvg(): string {
  const fixture = createPreviewSessionState();
  const fullEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
    termWidth: 112,
    detectedColorMode: 'none',
  });
  const fullVm = buildSnapshotViewModel(fixture, fullEff, PREVIEW_FIXTURE_NOW_MS);
  const fullLines = stripAnsi(renderAnsiBar(fullVm)).split('\n');

  const suppEff = resolveEffectiveConfig(createDefaultHudConfig('supplement'), {
    termWidth: 112,
    detectedColorMode: 'none',
  });
  const suppVm = buildSnapshotViewModel(fixture, suppEff, PREVIEW_FIXTURE_NOW_MS);
  const tmuxLine = renderTmuxBar(suppVm);

  const displayLines = [
    '$ codex-hud preview --preset full',
    ...fullLines,
    '',
    '$ codex-hud tmux --preset supplement',
    tmuxLine,
  ];

  const lineHeight = 22;
  const padTop = 56;
  const padBottom = 24;
  const width = 960;
  const height = padTop + displayLines.length * lineHeight + padBottom;

  const textNodes = displayLines
    .map((line, i) => {
      const y = padTop + (i + 1) * lineHeight;
      const fill = colorForLine(i, line);
      return `  <text x="24" y="${y}" fill="${fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="13.5" xml:space="preserve">${escapeXml(line)}</text>`;
    })
    .join('\n');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="codex-hud terminal preview">`,
    `  <rect width="${width}" height="${height}" rx="12" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>`,
    '  <circle cx="24" cy="22" r="5.5" fill="#f87171"/>',
    '  <circle cx="42" cy="22" r="5.5" fill="#facc15"/>',
    '  <circle cx="60" cy="22" r="5.5" fill="#4ade80"/>',
    `  <text x="${width / 2}" y="26" text-anchor="middle" fill="#94a3b8" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12">codex-hud — Native MCP Statusline &amp; Companion HUD</text>`,
    `  <line x1="0" y1="40" x2="${width}" y2="40" stroke="#1e293b" stroke-width="1"/>`,
    textNodes,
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
