import type { ResolvedQuotaWindow } from '../../domain/quota.ts';
import { formatCompactTokens, formatCountdownSeconds } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, remainingPctColor, renderProgressBar, truncateToWidth, usedPctColor } from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

export function formatQuotaWindowPlain(win: ResolvedQuotaWindow): string {
  const pct = Math.round(win.remainingPercent);
  const parts: string[] = [`${win.label} ${pct}%`];
  if (win.windowExpired) {
    parts.push('reset');
  } else if (win.remainingSeconds !== null) {
    parts.push(formatCountdownSeconds(win.remainingSeconds));
  }
  if (win.pace !== null) {
    if (win.pace.status === 'depleted') {
      parts.push('~0%');
    } else if (win.pace.status === 'depleting' && win.pace.etaToZeroSec !== null) {
      parts.push(`~0% ${formatCountdownSeconds(win.pace.etaToZeroSec)}`);
    } else if (win.pace.status === 'on_track') {
      parts.push(`~${Math.max(0, win.pace.projectedRemainingPct)}%`);
    }
  }
  return parts.join(' ');
}

function formatContextSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  const { usedTokens, effectiveWindow, usedPercent } = vm.context;
  if (usedPercent === null) return null;
  const pct = Math.round(usedPercent);
  const color = usedPctColor(pct, p);
  const bar = vm.config.isNarrow ? '' : `${renderProgressBar(pct, p, 8)} `;
  const tokensText =
    usedTokens !== null && effectiveWindow !== null
      ? ` ${p.gray}(${formatCompactTokens(usedTokens)}/${formatCompactTokens(effectiveWindow)})${p.reset}`
      : '';
  return `${p.gray}ctx${p.reset} ${bar}${color}${pct}%${p.reset}${tokensText}`;
}

function formatQuotaSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.quota === null || vm.quota.windows.length === 0) return null;
  const formatted = vm.quota.windows.map((win) => {
    const pct = Math.round(win.remainingPercent);
    const color = remainingPctColor(pct, p);
    const timer = win.windowExpired
      ? `${p.gray}reset${p.reset}`
      : win.remainingSeconds !== null
        ? `${p.gray}${formatCountdownSeconds(win.remainingSeconds)}${p.reset}`
        : '';
    let paceText = '';
    if (win.pace !== null) {
      if (win.pace.status === 'depleted') {
        paceText = ` ${p.red}~0%${p.reset}`;
      } else if (win.pace.status === 'depleting' && win.pace.etaToZeroSec !== null) {
        paceText = ` ${p.red}~0% ${formatCountdownSeconds(win.pace.etaToZeroSec)}${p.reset}`;
      } else if (win.pace.status === 'on_track') {
        paceText = ` ${p.gray}~${Math.max(0, win.pace.projectedRemainingPct)}%${p.reset}`;
      }
    }
    const timerSep = timer.length > 0 ? ` ${timer}` : '';
    return `${p.gray}${win.label}${p.reset} ${color}${pct}%${p.reset}${timerSep}${paceText}`;
  });
  return formatted.join(` ${p.gray}·${p.reset} `);
}

function formatCostSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.cost === null) return null;
  return `${p.gray}cost${p.reset} ${p.magenta}${vm.cost.formatted}${p.reset}`;
}

export function renderUsageLine(vm: SnapshotViewModel, palette: AnsiPalette): string {
  const segs = vm.enabledSegments;
  const parts: string[] = [];
  if (segs.has('context')) {
    const c = formatContextSegment(vm, palette);
    if (c !== null) parts.push(c);
  }
  if (segs.has('quota')) {
    const q = formatQuotaSegment(vm, palette);
    if (q !== null) parts.push(q);
  }
  if (segs.has('cost')) {
    const cost = formatCostSegment(vm, palette);
    if (cost !== null) parts.push(cost);
  }
  if (parts.length === 0) return '';
  const sep = ` ${palette.gray}│${palette.reset} `;
  return truncateToWidth(parts.join(sep), resolveLineBudget(vm.config.termWidth));
}
