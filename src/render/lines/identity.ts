import type { HudSeverity } from '../../domain/schema.ts';
import { formatSessionElapsed, formatTpsText, formatTtftMs } from '../../domain/telemetry.ts';
import type { ResolvedGitInfo, ResolvedModelInfo, SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

export const FAST_TPS_THRESHOLD: number = 80;
export const SLOW_TPS_THRESHOLD: number = 30;
export const GOOD_TTFT_MS: number = 3_000;
export const WARN_TTFT_MS: number = 8_000;
export const BAD_TTFT_MS: number = 15_000;
export const GOOD_CACHE_PCT: number = 80;

export function resolveEffortTierGlyph(effort: string): string {
  const low = effort.toLowerCase();
  if (low === 'max') return '✦';
  if (low === 'xhigh') return '●';
  if (low === 'high') return '◕';
  if (low === 'medium') return '◑';
  if (low === 'low') return '◔';
  return '◑';
}

export function formatModelPlain(model: ResolvedModelInfo, runState: string): string {
  if (model.name === null) return runState;
  const extraTags = [model.serviceTier, model.mode].filter((t): t is string => t !== null);
  const extraPart = extraTags.length > 0 ? ` · ${extraTags.join(' · ')}` : '';
  if (model.effort !== null) {
    const glyph = resolveEffortTierGlyph(model.effort);
    return `[${model.name} ${glyph} ${model.effort}${extraPart}]`;
  }
  return `[${model.name}${extraPart}]`;
}

export function formatGitDiffParts(vm: SnapshotViewModel): Array<{ text: string; color: 'green' | 'red' }> {
  const { git, config } = vm;
  if (git === null || config.isNarrow) return [];
  const { diffAdded = 0, diffDeleted = 0 } = git;
  const parts: Array<{ text: string; color: 'green' | 'red' }> = [];
  if (diffAdded > 0) parts.push({ text: `+${diffAdded}`, color: 'green' });
  if (diffDeleted > 0) parts.push({ text: `-${diffDeleted}`, color: 'red' });
  return parts;
}

export function formatLocationPlain(vm: SnapshotViewModel): string {
  const { cwdBasename, git } = vm;
  const parts: string[] = [];
  if (cwdBasename !== null && cwdBasename.length > 0) {
    parts.push(cwdBasename);
  }
  if (git !== null) {
    parts.push(`git:(${git.summary})`, ...formatGitDiffParts(vm).map(({ text }) => text));
  }
  return parts.join(' ');
}

function effortAnsiColor(effort: string, p: AnsiPalette): string {
  const low = effort.toLowerCase();
  if (low === 'max' || low === 'high') return p.yellow;
  if (low === 'xhigh') return p.white;
  if (low === 'medium') return p.cyan;
  return p.gray;
}

function formatModelAnsi(vm: SnapshotViewModel, p: AnsiPalette): string {
  const { name, effort, serviceTier, mode } = vm.model;
  if (name === null) {
    return `${p.gray}${vm.runState}${p.reset}`;
  }
  const extraTags = [serviceTier, mode].filter((t): t is string => t !== null);
  const extraPart = extraTags.length > 0 ? ` ${p.gray}· ${extraTags.join(' · ')}${p.reset}` : '';
  if (effort !== null) {
    const glyph = resolveEffortTierGlyph(effort);
    const eCol = effortAnsiColor(effort, p);
    return `${p.gray}[${p.reset}${p.bold}${p.cyan}${name}${p.reset} ${eCol}${glyph} ${effort}${p.reset}${extraPart}${p.gray}]${p.reset}`;
  }
  return `${p.gray}[${p.reset}${p.bold}${p.cyan}${name}${p.reset}${extraPart}${p.gray}]${p.reset}`;
}

function formatAnsiGitFlags(git: ResolvedGitInfo, p: AnsiPalette): string {
  const parts: string[] = [];
  if (git.conflicted > 0) parts.push(`${p.red}=${p.reset}`);
  if (git.staged > 0) parts.push(`${p.green}+${p.reset}`);
  if (git.unstaged > 0) parts.push(`${p.yellow}!${p.reset}`);
  if (git.deleted > 0) parts.push(`${p.red}-${p.reset}`);
  if (git.renamed > 0) parts.push(`${p.cyan}>${p.reset}`);
  if (git.untracked > 0) parts.push(`${p.gray}?${p.reset}`);
  if (git.stash > 0) parts.push(`${p.magenta}$${p.reset}`);
  return parts.join('');
}

function formatAnsiAheadBehind(git: ResolvedGitInfo, p: AnsiPalette): string {
  const parts: string[] = [];
  if (git.ahead > 0) parts.push(`${p.cyan}↑${git.ahead}${p.reset}`);
  if (git.behind > 0) parts.push(`${p.magenta}↓${git.behind}${p.reset}`);
  return parts.join('');
}

function formatLocationAnsi(vm: SnapshotViewModel, p: AnsiPalette, budget: number): string | null {
  const parts: string[] = [];
  if (vm.cwdBasename !== null && vm.cwdBasename.length > 0) {
    parts.push(`${p.bold}${p.blue}${vm.cwdBasename}${p.reset}`);
  }
  if (vm.git !== null) {
    const prefix = vm.git.detached ? `@${vm.git.branch}` : vm.git.branch;
    if (vm.config.isNarrow) {
      const dirtyMark = vm.git.dirty ? `${p.yellow}*${p.reset}` : '';
      parts.push(`${p.cyan}git:(${p.green}${prefix}${dirtyMark}${p.cyan})${p.reset}`);
    } else {
      const flags = formatAnsiGitFlags(vm.git, p);
      const ab = formatAnsiAheadBehind(vm.git, p);
      const suffixParts: string[] = [];
      if (flags.length > 0) suffixParts.push(flags);
      if (ab.length > 0) suffixParts.push(ab);
      const innerSuffix =
        suffixParts.length > 0 ? ` ${suffixParts.join(' ')}` : vm.git.dirty ? `${p.yellow}*${p.reset}` : '';
      parts.push(`${p.cyan}git:(${p.green}${prefix}${innerSuffix}${p.cyan})${p.reset}`);
    }
    const stats = formatGitDiffParts(vm).map(({ text, color }) => `${p[color]}${text}${p.reset}`);
    if (stats.length > 0 && visibleLen([...parts, ...stats].join(' ')) < budget) parts.push(...stats);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

function formatDurationAnsi(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.elapsedSeconds === null) return null;
  const text = formatSessionElapsed(vm.elapsedSeconds);
  return text.length > 0 ? `${p.gray}◷ ${p.white}${text}${p.reset}` : null;
}

function formatPerfAnsi(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  const parts: string[] = [];
  const { cache, lastTurnTtftMs, decodeTokensPerSec } = vm.performance;
  if (decodeTokensPerSec !== null) {
    const col =
      decodeTokensPerSec >= FAST_TPS_THRESHOLD ? p.green : decodeTokensPerSec < SLOW_TPS_THRESHOLD ? p.yellow : p.cyan;
    parts.push(`${col}${formatTpsText(decodeTokensPerSec)}${p.reset}`);
  }
  if (lastTurnTtftMs !== null) {
    const col =
      lastTurnTtftMs <= GOOD_TTFT_MS
        ? p.green
        : lastTurnTtftMs <= WARN_TTFT_MS
          ? p.white
          : lastTurnTtftMs <= BAD_TTFT_MS
            ? p.yellow
            : p.red;
    parts.push(`${p.gray}TTFT ${col}${formatTtftMs(lastTurnTtftMs)}${p.reset}`);
  }
  if (cache.hitPercent !== null) {
    const clamped = Math.max(0, Math.min(100, cache.hitPercent));
    const pctText = clamped >= 99.95 ? '100%' : `${Math.round(clamped)}%`;
    const isAnomaly = cache.anomalyDropPp !== null;
    const col = isAnomaly ? p.red : clamped >= GOOD_CACHE_PCT ? p.green : p.yellow;
    const tag = cache.isCumulativeFallback ? '~' : '';
    const bang = isAnomaly ? '!' : '';
    parts.push(`${p.gray}Cache ${col}${tag}${pctText}${bang}${p.reset}`);
  }
  return parts.length > 0 ? parts.join(` ${p.gray}·${p.reset} `) : null;
}

function ansiSeverityColor(severity: HudSeverity, p: AnsiPalette): string {
  return severity === 'danger' ? p.red : severity === 'warning' ? p.yellow : p.gray;
}

export function formatPermissionsAnsi(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.permissions === null) return null;
  const { label, severity } = vm.permissions;
  const color = ansiSeverityColor(severity, p);
  return severity === 'info' ? `${color}${label}${p.reset}` : `${p.bold}${color}${label}${p.reset}`;
}

function formatBadgesAnsi(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.badges.length === 0) return null;
  return vm.badges
    .map((badge) => {
      const color = ansiSeverityColor(badge.severity, p);
      return `${p.bold}${color}[${badge.label}]${p.reset}`;
    })
    .join(' ');
}

export function formatPerfPlainParts(vm: SnapshotViewModel): string[] {
  const parts: string[] = [];
  const { cache, lastTurnTtftMs, decodeTokensPerSec } = vm.performance;
  if (decodeTokensPerSec !== null) {
    parts.push(formatTpsText(decodeTokensPerSec));
  }
  if (lastTurnTtftMs !== null) {
    parts.push(`TTFT ${formatTtftMs(lastTurnTtftMs)}`);
  }
  if (cache.hitPercent !== null) {
    const clamped = Math.max(0, Math.min(100, cache.hitPercent));
    const pctText = clamped >= 99.95 ? '100%' : `${Math.round(clamped)}%`;
    const tag = cache.isCumulativeFallback ? '~' : '';
    const bang = cache.anomalyDropPp !== null ? '!' : '';
    parts.push(`Cache ${tag}${pctText}${bang}`);
  }
  return parts;
}

export function renderIdentityLines(vm: SnapshotViewModel, palette: AnsiPalette): string[] {
  const segs = vm.enabledSegments;
  const sep = ` ${palette.gray}│${palette.reset} `;
  const budget = resolveLineBudget(vm.config.termWidth);
  const primaryParts: string[] = [];
  if (segs.has('model')) {
    primaryParts.push(formatModelAnsi(vm, palette));
  }
  if (segs.has('badges')) {
    const perms = formatPermissionsAnsi(vm, palette);
    if (perms !== null) primaryParts.push(perms);
  }
  if (segs.has('git')) {
    const prefixWidth = primaryParts.length > 0 ? visibleLen(primaryParts.join(sep) + sep) : 0;
    const loc = formatLocationAnsi(vm, palette, budget - prefixWidth);
    if (loc !== null) primaryParts.push(loc);
  }
  if (segs.has('duration')) {
    const dur = formatDurationAnsi(vm, palette);
    if (dur !== null) primaryParts.push(dur);
  }

  const tailParts: string[] = [];
  if (segs.has('perf')) {
    const pf = formatPerfAnsi(vm, palette);
    if (pf !== null) tailParts.push(pf);
  }
  if (segs.has('badges')) {
    const b = formatBadgesAnsi(vm, palette);
    if (b !== null) tailParts.push(b);
  }

  if (primaryParts.length === 0 && tailParts.length === 0) return [];
  if (primaryParts.length === 0) {
    return [truncateToWidth(tailParts.join(sep), budget)];
  }
  if (tailParts.length === 0) {
    return [truncateToWidth(primaryParts.join(sep), budget)];
  }

  const primaryLine = primaryParts.join(sep);
  const tailLine = tailParts.join(sep);
  const combined = `${primaryLine}${sep}${tailLine}`;
  if (visibleLen(combined) <= budget) {
    return [combined];
  }
  return [truncateToWidth(primaryLine, budget), truncateToWidth(tailLine, budget)];
}
