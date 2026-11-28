import type { LineModuleId } from '../../domain/schema.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { getAnsiPalette, truncateToWidth } from '../ansi.ts';
import { formatOsc8Overflow } from '../file-link.ts';
import { renderActivityLine } from '../lines/activity.ts';
import { renderAgentsLine } from '../lines/agents.ts';
import { renderIdentityLine } from '../lines/identity.ts';
import { renderMcpsLine } from '../lines/mcps.ts';
import { renderSkillsLine } from '../lines/skills.ts';
import { renderToolsLine } from '../lines/tools.ts';
import { renderUsageLine } from '../lines/usage.ts';
import { resolveLineBudget } from '../pack-line.ts';

export interface AnsiBarRenderOptions {
  readonly snapshotUri?: string | null;
  readonly singleLine?: boolean;
}

function renderAnsiBarLines(vm: SnapshotViewModel, options: AnsiBarRenderOptions = {}): string[] {
  const palette = getAnsiPalette(vm.config.resolvedColorMode);
  const snapshotUri = vm.config.osc8Links && options.snapshotUri ? options.snapshotUri : null;
  const formatOverflow =
    snapshotUri !== null ? (hidden: number): string => formatOsc8Overflow(hidden, snapshotUri, palette) : undefined;

  const renderByLine = (lineId: LineModuleId): string => {
    switch (lineId) {
      case 'identity':
        return renderIdentityLine(vm, palette);
      case 'usage':
        return renderUsageLine(vm, palette);
      case 'activity':
        return renderActivityLine(vm, palette, { snapshotUri });
      case 'tools':
        return renderToolsLine(vm, palette, { formatOverflow });
      case 'skills':
        return renderSkillsLine(vm, palette, { formatOverflow });
      case 'mcps':
        return renderMcpsLine(vm, palette, { formatOverflow });
      case 'agents':
        return renderAgentsLine(vm, palette, { formatOverflow });
    }
  };

  const lines: string[] = [];
  for (const lineId of vm.enabledLines) {
    const rendered = renderByLine(lineId);
    if (rendered.length > 0) lines.push(rendered);
  }
  return lines;
}

export function renderAnsiBar(vm: SnapshotViewModel, options: AnsiBarRenderOptions = {}): string {
  const lines = renderAnsiBarLines(vm, options);
  if (lines.length === 0) return '';
  if (options.singleLine === true) {
    const palette = getAnsiPalette(vm.config.resolvedColorMode);
    const joined = lines.join(` ${palette.gray}│${palette.reset} `);
    return truncateToWidth(joined, resolveLineBudget(vm.config.termWidth));
  }
  return lines.join('\n');
}
