import type { NormalizedAgentItem } from '../../domain/activity.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { packActivityLine, type PackableLineItem } from '../pack-line.ts';
import type { OverflowRenderOptions } from './tools.ts';

function formatAgentParts(
  item: NormalizedAgentItem,
  p: AnsiPalette,
): { readonly sym: string; readonly label: string; readonly color: string } {
  const sym =
    item.status === 'running'
      ? `${p.yellow}◐${p.reset}`
      : item.status === 'failed'
        ? `${p.red}✗${p.reset}`
        : item.status === 'interrupted'
          ? `${p.yellow}!${p.reset}`
          : `${p.green}✓${p.reset}`;
  const roleTag = item.role !== null ? `:${item.role}` : '';
  const modelTag = item.model !== null ? ` (${item.model})` : '';
  const color = item.status === 'running' ? p.magenta : item.status === 'failed' ? p.red : p.gray;
  return { sym, label: `${item.name}${roleTag}${modelTag}`, color };
}

export function renderAgentsLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: OverflowRenderOptions = {},
): string {
  if (vm.activity.agents.length === 0) return '';
  const items: PackableLineItem[] = vm.activity.agents.map((item) => {
    const { sym, label, color } = formatAgentParts(item, palette);
    return {
      render: (): string => `${sym} ${color}${label}${palette.reset}`,
      renderEllipsized: (maxCols: number): string =>
        `${sym} ${color}${truncateToWidth(label, Math.max(1, maxCols - 2))}${palette.reset}`,
    };
  });

  return packActivityLine({
    prefix: `${palette.magenta}Agents:${palette.reset} `,
    separator: ` ${palette.gray}|${palette.reset} `,
    items,
    maxItems: vm.config.maxItemsPerLine,
    termWidth: vm.config.termWidth,
    palette,
    formatOverflow: options.formatOverflow,
  });
}
