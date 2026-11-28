import type { NormalizedToolItem } from '../../domain/activity.ts';
import { formatDurationMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { packActivityLine, type PackableLineItem } from '../pack-line.ts';

export interface OverflowRenderOptions {
  readonly formatOverflow?: (hiddenCount: number) => string;
}

function statusSymbol(status: NormalizedToolItem['status'], p: AnsiPalette): string {
  if (status === 'running') return `${p.cyan}▸${p.reset}`;
  if (status === 'failed') return `${p.red}✗${p.reset}`;
  if (status === 'interrupted') return `${p.yellow}!${p.reset}`;
  return `${p.green}✓${p.reset}`;
}

function buildToolLabel(item: NormalizedToolItem): string {
  const base = item.target !== null ? `${item.name}(${item.target})` : item.name;
  const countTag = item.count > 1 ? ` x${item.count}` : '';
  const durTag = item.status !== 'running' && item.durationMs !== null ? ` ${formatDurationMs(item.durationMs)}` : '';
  return `${base}${countTag}${durTag}`;
}

export function renderToolsLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: OverflowRenderOptions = {},
): string {
  if (vm.activity.tools.length === 0) return '';
  const items: PackableLineItem[] = vm.activity.tools.map((item) => {
    const sym = statusSymbol(item.status, palette);
    const label = buildToolLabel(item);
    const color = item.status === 'running' ? palette.white : item.status === 'failed' ? palette.red : palette.gray;
    return {
      render: (): string => `${sym} ${color}${label}${palette.reset}`,
      renderEllipsized: (maxCols: number): string =>
        `${sym} ${color}${truncateToWidth(label, Math.max(1, maxCols - 2))}${palette.reset}`,
    };
  });

  return packActivityLine({
    prefix: `${palette.gray}tools${palette.reset} `,
    separator: ` ${palette.gray}·${palette.reset} `,
    items,
    maxItems: vm.config.maxItemsPerLine,
    termWidth: vm.config.termWidth,
    palette,
    formatOverflow: options.formatOverflow,
  });
}
