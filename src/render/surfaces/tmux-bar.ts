import { formatCompactTokens, formatSessionElapsed } from '../../domain/telemetry.ts';
import { escapeTmuxText } from '../../domain/text.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { buildActivitySummaryCategories, formatToolFrequencyLabels } from '../lines/activity.ts';
import { formatLocationPlain, formatModelPlain, formatPerfPlainParts } from '../lines/identity.ts';
import { formatContextPctText, formatQuotaWindowPlain } from '../lines/usage.ts';

const TMUX_BAR_WIDTH = 10;

function tmuxStyle(style: string, rawText: string, colored: boolean): string {
  const safe = escapeTmuxText(rawText);
  if (!colored) return safe;
  return `#[${style}]${safe}#[default]`;
}

function tmuxUsedColor(pct: number): string {
  if (pct >= 80) return 'fg=red,bold';
  if (pct >= 50) return 'fg=yellow';
  return 'fg=cyan';
}

function tmuxRemainingColor(pct: number): string {
  if (pct < 20) return 'fg=red,bold';
  if (pct < 50) return 'fg=yellow';
  return 'fg=green';
}

function buildTmuxContextBar(pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct));
  let filled = Math.round((clamped / 100) * TMUX_BAR_WIDTH);
  if (clamped > 0 && filled === 0) filled = 1;
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, TMUX_BAR_WIDTH - filled))}`;
}

export function renderTmuxBar(vm: SnapshotViewModel): string {
  const colored = vm.config.resolvedColorMode !== 'none';
  const segs = vm.enabledSegments;
  const parts: string[] = [];

  if (vm.enabledLines.includes('identity')) {
    if (segs.has('model')) {
      const label = formatModelPlain(vm.model, vm.runState);
      parts.push(tmuxStyle(vm.model.name !== null ? 'fg=cyan,bold' : 'fg=colour245', label, colored));
    }
    if (segs.has('git')) {
      const loc = formatLocationPlain(vm.cwdBasename, vm.git);
      if (loc.length > 0) {
        const style = vm.git !== null ? (vm.git.dirty ? 'fg=yellow' : 'fg=green') : 'fg=blue,bold';
        parts.push(tmuxStyle(style, loc, colored));
      }
    }
    if (segs.has('duration') && vm.elapsedSeconds !== null) {
      const dur = formatSessionElapsed(vm.elapsedSeconds);
      if (dur.length > 0) {
        parts.push(tmuxStyle('fg=white', `◷ ${dur}`, colored));
      }
    }
    if (segs.has('perf')) {
      const bits = formatPerfPlainParts(vm);
      if (bits.length > 0) {
        const style = vm.performance.cache.anomalyDropPp !== null ? 'fg=red,bold' : 'fg=colour250';
        parts.push(tmuxStyle(style, bits.join(' · '), colored));
      }
    }
    if (segs.has('badges')) {
      for (const badge of vm.badges) {
        const style =
          badge.severity === 'danger'
            ? 'fg=red,bold'
            : badge.severity === 'warning'
              ? 'fg=yellow,bold'
              : 'fg=colour245';
        parts.push(tmuxStyle(style, `[${badge.label}]`, colored));
      }
    }
  }

  if (vm.enabledLines.includes('usage')) {
    if (segs.has('context') && vm.context.usedPercent !== null) {
      const clamped = Math.max(0, Math.min(100, vm.context.usedPercent));
      const bar = buildTmuxContextBar(clamped);
      const tokPart =
        vm.context.usedTokens !== null && vm.context.effectiveWindow !== null
          ? ` (${formatCompactTokens(vm.context.usedTokens)}/${formatCompactTokens(vm.context.effectiveWindow)})`
          : '';
      parts.push(
        tmuxStyle(tmuxUsedColor(clamped), `Context ${bar} ${formatContextPctText(clamped)}${tokPart}`, colored),
      );
    }
    if (segs.has('quota') && vm.quota !== null && vm.quota.windows.length > 0) {
      const renderedWindows = vm.quota.windows.map((win) =>
        tmuxStyle(tmuxRemainingColor(Math.round(win.remainingPercent)), formatQuotaWindowPlain(win), colored),
      );
      const subSep = colored ? ' #[fg=colour240]|#[default] ' : ' | ';
      parts.push(renderedWindows.join(subSep));
    }
    if (segs.has('cost') && vm.cost !== null) {
      parts.push(tmuxStyle('fg=magenta', `cost ${vm.cost.formatted}`, colored));
    }
  }

  const hasActivity = vm.enabledLines.includes('activity');
  const allCats = buildActivitySummaryCategories(vm);
  const selectedCats = hasActivity ? allCats : allCats.filter((cat) => vm.enabledLines.includes(cat.kind));
  const actBits: string[] = [];
  let hasActFail = selectedCats.some((cat) => cat.hasFailure);

  if (!hasActivity && vm.enabledLines.includes('tools')) {
    const formattedTools = formatToolFrequencyLabels(vm);
    if (formattedTools.entries.length > 0) {
      const toolParts = [...formattedTools.entries];
      if (formattedTools.overflowCount > 0) toolParts.push(`(+${formattedTools.overflowCount})`);
      actBits.push(toolParts.join(' | '));
      if (formattedTools.hasFailure) hasActFail = true;
    }
  }
  for (const cat of selectedCats) {
    actBits.push(cat.header);
  }
  if (actBits.length > 0) {
    parts.push(tmuxStyle(hasActFail ? 'fg=yellow' : 'fg=colour245', actBits.join(' │ '), colored));
  }

  if (parts.length === 0) return '';
  const sep = colored ? ' #[fg=colour240]│#[default] ' : ' │ ';
  return parts.join(sep);
}
