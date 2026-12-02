import { formatRemainingQuotaPct, type ResolvedQuotaWindow, URGENT_QUOTA_ETA_SEC } from '../../domain/quota.ts';
import { formatCompactTokens, formatQuotaCountdown, type ResolvedContextTelemetry } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import {
  type AnsiPalette,
  computeProgressBarCells,
  type ProgressBarCells,
  remainingPctColor,
  renderProgressBar,
  truncateToWidth,
  usedPctColor,
} from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

export interface QuotaWindowDisplay {
  readonly label: string;
  readonly pctText: string;
  readonly remainingPct: number;
  readonly showLeft: boolean;
  readonly resetText: string | null;
  readonly etaText: string | null;
  readonly etaUrgent: boolean;
}

export function describeQuotaWindow(
  win: ResolvedQuotaWindow,
  options: { readonly compact?: boolean } = {},
): QuotaWindowDisplay {
  const compact = options.compact === true;
  const formatted = formatRemainingQuotaPct(win.remainingPercent);
  let pctText = formatted.text;
  let resetText: string | null = null;
  let etaText: string | null = null;
  let etaUrgent = false;

  if (win.windowExpired) {
    resetText = 'reset';
  } else if (!formatted.isFull && win.remainingSeconds !== null && win.remainingSeconds > 0) {
    resetText = formatQuotaCountdown(win.remainingSeconds);
    if (win.pace?.status === 'depleting') {
      const eta = win.pace.etaToZeroSec !== null ? formatQuotaCountdown(win.pace.etaToZeroSec) : '';
      if (!compact && eta.length > 0) {
        etaText = `~0% ${eta}`;
        etaUrgent =
          win.pace.etaToZeroSec !== null &&
          (win.pace.etaToZeroSec < 0.5 * win.remainingSeconds || win.pace.etaToZeroSec < URGENT_QUOTA_ETA_SEC);
      } else {
        pctText = `${pctText}!`;
      }
    }
  }

  return {
    label: win.label,
    pctText,
    remainingPct: win.remainingPercent,
    showLeft: !compact,
    resetText,
    etaText,
    etaUrgent,
  };
}

export function formatQuotaWindowPlain(win: ResolvedQuotaWindow, options: { readonly compact?: boolean } = {}): string {
  const d = describeQuotaWindow(win, options);
  const leftPart = d.showLeft ? ' left' : '';
  if (d.resetText === null) {
    return `${d.label}: ${d.pctText}${leftPart}`;
  }
  const inner = d.etaText !== null ? `${d.resetText} · ${d.etaText}` : d.resetText;
  return `${d.label}: ${d.pctText}${leftPart} (${inner})`;
}

export interface ContextDisplay extends ProgressBarCells {
  readonly hasProgress: boolean;
  readonly barText: string;
  readonly pctText: string;
  readonly tokensText: string | null;
}

function formatContextPctText(usedPercent: number): string {
  return usedPercent > 0 && usedPercent < 1 ? `${usedPercent.toFixed(1)}%` : `${Math.round(usedPercent)}%`;
}

export function describeContextDisplay(context: ResolvedContextTelemetry): ContextDisplay {
  const { usedTokens, effectiveWindow, usedPercent } = context;
  const cells = computeProgressBarCells(usedPercent ?? 0);
  const barText = `${cells.filledText}${cells.emptyText}`;

  if (usedPercent !== null) {
    const tokensText =
      usedTokens !== null && effectiveWindow !== null
        ? `(${formatCompactTokens(usedTokens)}/${formatCompactTokens(effectiveWindow)})`
        : null;
    return {
      ...cells,
      hasProgress: cells.clampedPercent > 0,
      barText,
      pctText: formatContextPctText(cells.clampedPercent),
      tokensText,
    };
  }

  const hasPositiveTokensWithoutWindow = usedTokens !== null && usedTokens > 0 && effectiveWindow === null;
  const tokensText =
    effectiveWindow !== null
      ? `(${formatCompactTokens(usedTokens ?? 0)}/${formatCompactTokens(effectiveWindow)})`
      : hasPositiveTokensWithoutWindow
        ? `(${formatCompactTokens(usedTokens)})`
        : null;

  return {
    ...cells,
    hasProgress: false,
    barText,
    pctText: hasPositiveTokensWithoutWindow ? '--' : '0%',
    tokensText,
  };
}

function formatContextSegment(vm: SnapshotViewModel, p: AnsiPalette): string {
  const d = describeContextDisplay(vm.context);
  const bar = vm.config.isNarrow ? '' : `${renderProgressBar(d, p)} `;
  const pctStyled = d.hasProgress
    ? `${p.bold}${usedPctColor(d.clampedPercent, p)}${d.pctText}${p.reset}`
    : `${p.gray}${d.pctText}${p.reset}`;
  const tokensText = d.tokensText !== null ? ` ${p.gray}${d.tokensText}${p.reset}` : '';
  return `${p.gray}Context${p.reset} ${bar}${pctStyled}${tokensText}`;
}

function formatQuotaWindowAnsi(win: ResolvedQuotaWindow, compact: boolean, p: AnsiPalette): string {
  const d = describeQuotaWindow(win, { compact });
  const valColor = remainingPctColor(d.remainingPct, p);
  const leftPart = d.showLeft ? ` ${p.gray}left${p.reset}` : '';
  if (d.resetText === null) {
    return `${p.white}${d.label}:${p.reset} ${valColor}${d.pctText}${p.reset}${leftPart}`;
  }
  const etaPart = d.etaText !== null ? ` · ${d.etaUrgent ? p.red : p.yellow}${d.etaText}${p.gray}` : '';
  return `${p.white}${d.label}:${p.reset} ${valColor}${d.pctText}${p.reset}${leftPart} ${p.gray}(${d.resetText}${etaPart})${p.reset}`;
}

function formatQuotaSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.quota === null || vm.quota.windows.length === 0) return null;
  const compact = vm.config.isNarrow;
  const formatted = vm.quota.windows.map((win) => formatQuotaWindowAnsi(win, compact, p));
  return formatted.join(` ${p.gray}|${p.reset} `);
}

function formatCostSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.cost === null) return null;
  return `${p.gray}cost${p.reset} ${p.magenta}${vm.cost.formatted}${p.reset}`;
}

export function renderUsageLines(vm: SnapshotViewModel, palette: AnsiPalette): string[] {
  const segs = vm.enabledSegments;
  const parts: string[] = [];
  if (segs.has('context')) {
    parts.push(formatContextSegment(vm, palette));
  }
  if (segs.has('quota')) {
    const q = formatQuotaSegment(vm, palette);
    if (q !== null) parts.push(q);
  }
  if (segs.has('cost')) {
    const cost = formatCostSegment(vm, palette);
    if (cost !== null) parts.push(cost);
  }

  if (parts.length === 0) return [];
  const sep = ` ${palette.gray}│${palette.reset} `;
  return [truncateToWidth(parts.join(sep), resolveLineBudget(vm.config.termWidth))];
}
