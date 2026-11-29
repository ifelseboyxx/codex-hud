import type { NormalizedMcpItem } from '../../domain/activity.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { packActivityLine, type PackableLineItem } from '../pack-line.ts';
import type { OverflowRenderOptions } from './tools.ts';

function formatMcpParts(
  item: NormalizedMcpItem,
  p: AnsiPalette,
): { readonly sym: string; readonly label: string; readonly color: string } {
  const sym =
    item.status === 'running'
      ? `${p.yellow}◐${p.reset}`
      : item.status === 'failed'
        ? `${p.red}✗${p.reset}`
        : item.status === 'completed'
          ? `${p.green}✓${p.reset}`
          : `${p.gray}○${p.reset}`;
  const callPart = item.tool !== null ? `${item.server}:${item.tool}` : item.server;
  const countPart = item.callCount > 1 ? ` ×${item.callCount}` : '';
  const failPart = item.failCount > 0 ? ` (!${item.failCount})` : '';
  const color =
    item.status === 'running'
      ? p.cyan
      : item.status === 'failed'
        ? p.red
        : item.status === 'completed'
          ? p.white
          : p.gray;
  return { sym, label: `${callPart}${countPart}${failPart}`, color };
}

export function renderMcpsLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: OverflowRenderOptions = {},
): string {
  if (vm.activity.mcps.length === 0) return '';
  const items: PackableLineItem[] = vm.activity.mcps.map((item) => {
    const { sym, label, color } = formatMcpParts(item, palette);
    return {
      render: (): string => `${sym} ${color}${label}${palette.reset}`,
      renderEllipsized: (maxCols: number): string =>
        `${sym} ${color}${truncateToWidth(label, Math.max(1, maxCols - 2))}${palette.reset}`,
    };
  });

  return packActivityLine({
    prefix: `${palette.gray}MCPs (${vm.activity.mcps.length}):${palette.reset} `,
    separator: ` ${palette.gray}|${palette.reset} `,
    items,
    maxItems: vm.config.maxItemsPerLine,
    termWidth: vm.config.termWidth,
    palette,
    formatOverflow: options.formatOverflow,
  });
}
