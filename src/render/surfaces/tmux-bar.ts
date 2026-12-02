import type { HudSeverity } from '../../domain/schema.ts';
import { formatSessionElapsed } from '../../domain/telemetry.ts';
import { escapeTmuxText } from '../../domain/text.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { buildActivitySummaryCategories, formatToolFrequencyLabels } from '../lines/activity.ts';
import { formatLocationPlain, formatModelPlain, formatPerfPlainParts } from '../lines/identity.ts';
import { describeContextDisplay, formatQuotaWindowPlain } from '../lines/usage.ts';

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

function tmuxSeverityStyle(severity: HudSeverity): string {
  return severity === 'danger' ? 'fg=red,bold' : severity === 'warning' ? 'fg=yellow,bold' : 'fg=colour245';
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
    if (segs.has('badges') && vm.permissions !== null) {
      parts.push(tmuxStyle(tmuxSeverityStyle(vm.permissions.severity), vm.permissions.label, colored));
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
        parts.push(tmuxStyle(tmuxSeverityStyle(badge.severity), `[${badge.label}]`, colored));
      }
    }
  }

  if (vm.enabledLines.includes('usage')) {
    if (segs.has('context')) {
      const d = describeContextDisplay(vm.context);
      const tokPart = d.tokensText !== null ? ` ${d.tokensText}` : '';
      const style = d.hasProgress ? tmuxUsedColor(d.clampedPercent) : 'fg=colour245';
      parts.push(tmuxStyle(style, `Context ${d.barText} ${d.pctText}${tokPart}`, colored));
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
