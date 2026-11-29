import type { ResolvedQuotaWindow } from '../../domain/quota.ts';
import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import {
  type AnsiPalette,
  remainingPctColor,
  renderProgressBar,
  truncateToWidth,
  usedPctColor,
  visibleLen,
} from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

export function formatQuotaResetSuffix(win: ResolvedQuotaWindow): string {
  if (win.windowExpired) return '(reset)';
  if (win.resetLabel !== null) return `(resets ${win.resetLabel})`;
  return '';
}

export function formatQuotaWindowPlain(win: ResolvedQuotaWindow): string {
  const pct = Math.round(win.remainingPercent);
  const suffix = formatQuotaResetSuffix(win);
  return suffix.length > 0 ? `${win.label} ${pct}% ${suffix}` : `${win.label} ${pct}%`;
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
    const suffix = formatQuotaResetSuffix(win);
    const resetPart = suffix.length > 0 ? ` ${p.gray}${suffix}${p.reset}` : '';
    return `${p.gray}${win.label}${p.reset} ${color}${pct}%${p.reset}${resetPart}`;
  });
  return formatted.join(` ${p.gray}·${p.reset} `);
}

function formatCostSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.cost === null) return null;
  return `${p.gray}cost${p.reset} ${p.magenta}${vm.cost.formatted}${p.reset}`;
}

function formatPerfSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  const parts: string[] = [];
  const { cache, lastTurnTtftMs, decodeTokensPerSec } = vm.performance;
  if (cache.hitPercent !== null) {
    const pctText = `${Math.round(cache.hitPercent)}%`;
    const color = cache.anomalyDropPp !== null ? p.red : cache.hitPercent >= 75 ? p.green : p.yellow;
    const tag = cache.isCumulativeFallback ? '~' : '';
    parts.push(`${p.gray}cache:${p.reset}${color}${tag}${pctText}${p.reset}`);
  }
  if (lastTurnTtftMs !== null) {
    parts.push(`${p.gray}ttft:${p.reset}${p.white}${formatDurationMs(lastTurnTtftMs)}${p.reset}`);
  }
  if (decodeTokensPerSec !== null) {
    parts.push(`${p.gray}tps:${p.reset}${p.cyan}${decodeTokensPerSec.toFixed(1)}${p.reset}`);
  }
  return parts.length > 0 ? parts.join(` ${p.gray}·${p.reset} `) : null;
}

function formatBadgesSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.badges.length === 0) return null;
  return vm.badges
    .map((badge) => {
      const color = badge.severity === 'danger' ? p.red : badge.severity === 'warning' ? p.yellow : p.gray;
      return `${p.bold}${color}[${badge.label}]${p.reset}`;
    })
    .join(' ');
}

export function renderUsageLines(vm: SnapshotViewModel, palette: AnsiPalette): string[] {
  const segs = vm.enabledSegments;
  const nativeParts: string[] = [];
  if (segs.has('context')) {
    const c = formatContextSegment(vm, palette);
    if (c !== null) nativeParts.push(c);
  }
  if (segs.has('quota')) {
    const q = formatQuotaSegment(vm, palette);
    if (q !== null) nativeParts.push(q);
  }
  if (segs.has('cost')) {
    const cost = formatCostSegment(vm, palette);
    if (cost !== null) nativeParts.push(cost);
  }

  const enhancedParts: string[] = [];
  if (segs.has('perf')) {
    const pf = formatPerfSegment(vm, palette);
    if (pf !== null) enhancedParts.push(pf);
  }
  if (segs.has('badges')) {
    const b = formatBadgesSegment(vm, palette);
    if (b !== null) enhancedParts.push(b);
  }

  if (nativeParts.length === 0 && enhancedParts.length === 0) return [];
  const sep = ` ${palette.gray}│${palette.reset} `;
  const budget = resolveLineBudget(vm.config.termWidth);

  if (nativeParts.length === 0) {
    return [truncateToWidth(enhancedParts.join(sep), budget)];
  }
  if (enhancedParts.length === 0) {
    return [truncateToWidth(nativeParts.join(sep), budget)];
  }

  const nativeLine = nativeParts.join(sep);
  const enhancedLine = enhancedParts.join(sep);
  const combined = `${nativeLine}${sep}${enhancedLine}`;
  if (visibleLen(combined) <= budget) {
    return [combined];
  }
  return [truncateToWidth(nativeLine, budget), truncateToWidth(enhancedLine, budget)];
}
