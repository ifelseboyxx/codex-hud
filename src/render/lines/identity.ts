import { formatDurationMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

function formatModelSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  const { name, effort, serviceTier, mode } = vm.model;
  if (name === null) {
    return `${p.gray}${vm.runState}${p.reset}`;
  }
  const tags: string[] = [];
  if (effort !== null) tags.push(effort);
  if (serviceTier !== null) tags.push(serviceTier);
  if (mode !== null) tags.push(mode);
  const meta = tags.length > 0 ? ` ${p.gray}(${tags.join(' · ')})${p.reset}` : '';
  return `${p.bold}${p.cyan}${name}${p.reset}${meta}`;
}

function formatGitSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.git === null) return null;
  const color = vm.git.dirty ? p.yellow : p.green;
  return `${p.gray}git:${p.reset}${color}${vm.git.summary}${p.reset}`;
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

export function renderIdentityLine(vm: SnapshotViewModel, palette: AnsiPalette): string {
  const segs = vm.enabledSegments;
  const parts: string[] = [];
  if (segs.has('model')) {
    const m = formatModelSegment(vm, palette);
    if (m !== null) parts.push(m);
  }
  if (segs.has('git')) {
    const g = formatGitSegment(vm, palette);
    if (g !== null) parts.push(g);
  }
  if (segs.has('perf')) {
    const pf = formatPerfSegment(vm, palette);
    if (pf !== null) parts.push(pf);
  }
  if (segs.has('badges')) {
    const b = formatBadgesSegment(vm, palette);
    if (b !== null) parts.push(b);
  }
  if (parts.length === 0) return '';
  const sep = ` ${palette.gray}│${palette.reset} `;
  return truncateToWidth(parts.join(sep), resolveLineBudget(vm.config.termWidth));
}
