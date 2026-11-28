import { isFiniteNum } from '../domain/guards.ts';
import { type AnsiPalette, DEFAULT_TERM_WIDTH, truncateToWidth, visibleLen } from './ansi.ts';

export interface PackableLineItem {
  readonly render: () => string;
  readonly renderEllipsized: (maxCols: number) => string;
}

export interface PackActivityLineInput {
  readonly prefix: string;
  readonly separator: string;
  readonly items: readonly PackableLineItem[];
  readonly maxItems: number;
  readonly termWidth?: number;
  readonly palette: AnsiPalette;
  readonly formatOverflow?: (hiddenCount: number) => string;
}

const MIN_COMPACT_PREFIX_COLS = 4;

export function resolveLineBudget(termWidth?: number): number {
  const width = isFiniteNum(termWidth) && termWidth > 0 ? Math.floor(termWidth) : DEFAULT_TERM_WIDTH;
  return Math.max(1, width - 1);
}

function formatDefaultOverflow(hiddenCount: number, palette: AnsiPalette): string {
  return `${palette.gray}+${hiddenCount} more${palette.reset}`;
}

function compressPrefix(prefix: string, prefixBudget: number): string {
  const trimmed = prefix.trimEnd();
  if (prefixBudget < MIN_COMPACT_PREFIX_COLS || trimmed.length === 0) return '';
  return `${truncateToWidth(trimmed, prefixBudget - 1)} `;
}

function fitSinglePackableItem(prefix: string, item: PackableLineItem, suffix: string, budget: number): string {
  const prefixCols = visibleLen(prefix);
  const suffixCols = visibleLen(suffix);
  const avail = budget - prefixCols - suffixCols;
  if (avail >= 1) return `${prefix}${item.renderEllipsized(avail)}${suffix}`;

  const rem = budget - suffixCols;
  if (rem >= 1) {
    const minItemCols = prefix.trim().length === 0 ? rem : Math.min(4, Math.max(1, Math.floor(rem / 2)));
    const compactPrefix = compressPrefix(prefix, rem - minItemCols);
    const itemCols = Math.max(1, rem - visibleLen(compactPrefix));
    return `${compactPrefix}${item.renderEllipsized(itemCols)}${suffix}`;
  }
  return truncateToWidth(`${prefix}${item.render()}${suffix}`, budget);
}

export function packActivityLine(input: PackActivityLineInput): string {
  const { prefix, separator, items, maxItems, termWidth, palette } = input;
  const total = items.length;
  if (total === 0 || maxItems <= 0) return '';

  const budget = resolveLineBudget(termWidth);
  const formatOverflow = input.formatOverflow ?? ((hidden: number): string => formatDefaultOverflow(hidden, palette));
  const prefixCols = visibleLen(prefix);
  const sepCols = visibleLen(separator);
  const limit = Math.min(total, maxItems);

  const rendered: string[] = [];
  const widths: number[] = [];
  for (let i = 0; i < limit; i += 1) {
    const item = items[i];
    if (!item) continue;
    const text = item.render();
    rendered.push(text);
    widths.push(visibleLen(text));
  }

  if (total <= maxItems) {
    let fullCols = prefixCols;
    for (let i = 0; i < rendered.length; i += 1) {
      fullCols += (i > 0 ? sepCols : 0) + (widths[i] ?? 0);
    }
    if (fullCols <= budget) {
      return `${prefix}${rendered.join(separator)}`;
    }
    if (total === 1 && items[0]) {
      return fitSinglePackableItem(prefix, items[0], '', budget);
    }
  }

  const maxK = Math.min(maxItems, total - 1);
  let bestK = 0;
  let runningCols = prefixCols;
  for (let k = 1; k <= maxK; k += 1) {
    runningCols += (k > 1 ? sepCols : 0) + (widths[k - 1] ?? 0);
    const overflowCols = visibleLen(formatOverflow(total - k));
    if (runningCols + sepCols + overflowCols <= budget) {
      bestK = k;
    } else {
      break;
    }
  }

  if (bestK === 0 && items[0]) {
    const overflow = formatOverflow(total - 1);
    return fitSinglePackableItem(prefix, items[0], `${separator}${overflow}`, budget);
  }
  return `${prefix}${rendered.slice(0, bestK).join(separator)}${separator}${formatOverflow(total - bestK)}`;
}
