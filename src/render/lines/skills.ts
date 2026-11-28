import type { NormalizedSkillItem } from '../../domain/activity.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { packActivityLine, type PackableLineItem } from '../pack-line.ts';
import type { OverflowRenderOptions } from './tools.ts';

function formatSkillTag(item: NormalizedSkillItem, p: AnsiPalette): { readonly raw: string; readonly color: string } {
  const count = item.invokedCount > 1 ? ` x${item.invokedCount}` : '';
  if (item.source === 'explicit') {
    return { raw: `$${item.name}${count}`, color: p.green };
  }
  if (item.source === 'implicit') {
    return { raw: `~${item.name}${count}`, color: p.yellow };
  }
  return { raw: item.name, color: p.gray };
}

export function renderSkillsLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: OverflowRenderOptions = {},
): string {
  if (vm.activity.skills.length === 0) return '';
  const items: PackableLineItem[] = vm.activity.skills.map((item) => {
    const { raw, color } = formatSkillTag(item, palette);
    return {
      render: (): string => `${color}${raw}${palette.reset}`,
      renderEllipsized: (maxCols: number): string => `${color}${truncateToWidth(raw, maxCols)}${palette.reset}`,
    };
  });

  return packActivityLine({
    prefix: `${palette.gray}skills${palette.reset} `,
    separator: ` ${palette.gray}·${palette.reset} `,
    items,
    maxItems: vm.config.maxItemsPerLine,
    termWidth: vm.config.termWidth,
    palette,
    formatOverflow: options.formatOverflow,
  });
}
