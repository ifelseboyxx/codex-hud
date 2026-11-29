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
import { renderUsageLines } from '../lines/usage.ts';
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

  const renderByLine = (lineId: LineModuleId): string[] => {
    switch (lineId) {
      case 'identity': {
        const rendered = renderIdentityLine(vm, palette);
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'usage':
        return renderUsageLines(vm, palette);
      case 'activity': {
        const rendered = renderActivityLine(vm, palette, { snapshotUri });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'tools': {
        const rendered = renderToolsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'skills': {
        const rendered = renderSkillsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'mcps': {
        const rendered = renderMcpsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'agents': {
        const rendered = renderAgentsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
    }
  };

  const lines: string[] = [];
  for (const lineId of vm.enabledLines) {
    lines.push(...renderByLine(lineId));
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
