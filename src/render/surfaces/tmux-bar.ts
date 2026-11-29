import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import { escapeTmuxText } from '../../domain/text.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { formatActivitySummaryTokens } from '../lines/activity.ts';
import { formatQuotaWindowPlain } from '../lines/usage.ts';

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

export function renderTmuxBar(vm: SnapshotViewModel): string {
  const colored = vm.config.resolvedColorMode !== 'none';
  const segs = vm.enabledSegments;
  const parts: string[] = [];

  if (vm.enabledLines.includes('identity')) {
    if (segs.has('model')) {
      if (vm.model.name !== null) {
        const tags = [vm.model.effort, vm.model.serviceTier, vm.model.mode].filter((t): t is string => t !== null);
        const label = tags.length > 0 ? `${vm.model.name} (${tags.join(' · ')})` : vm.model.name;
        parts.push(tmuxStyle('fg=cyan,bold', label, colored));
      } else {
        parts.push(tmuxStyle('fg=colour245', vm.runState, colored));
      }
    }
    if (segs.has('git') && vm.git !== null) {
      parts.push(tmuxStyle(vm.git.dirty ? 'fg=yellow' : 'fg=green', `git:${vm.git.summary}`, colored));
    }
  }

  if (vm.enabledLines.includes('usage')) {
    if (segs.has('context') && vm.context.usedPercent !== null) {
      const pct = Math.round(vm.context.usedPercent);
      const tokPart =
        vm.context.usedTokens !== null && vm.context.effectiveWindow !== null
          ? ` (${formatCompactTokens(vm.context.usedTokens)}/${formatCompactTokens(vm.context.effectiveWindow)})`
          : '';
      parts.push(tmuxStyle(tmuxUsedColor(pct), `ctx ${pct}%${tokPart}`, colored));
    }
    if (segs.has('quota') && vm.quota !== null) {
      for (const win of vm.quota.windows) {
        parts.push(
          tmuxStyle(tmuxRemainingColor(Math.round(win.remainingPercent)), formatQuotaWindowPlain(win), colored),
        );
      }
    }
    if (segs.has('cost') && vm.cost !== null) {
      parts.push(tmuxStyle('fg=magenta', `cost ${vm.cost.formatted}`, colored));
    }
    if (segs.has('perf')) {
      const bits: string[] = [];
      if (vm.performance.cache.hitPercent !== null) {
        const tag = vm.performance.cache.isCumulativeFallback ? '~' : '';
        bits.push(`cache:${tag}${Math.round(vm.performance.cache.hitPercent)}%`);
      }
      if (vm.performance.lastTurnTtftMs !== null) {
        bits.push(`ttft:${formatDurationMs(vm.performance.lastTurnTtftMs)}`);
      }
      if (vm.performance.decodeTokensPerSec !== null) {
        bits.push(`tps:${vm.performance.decodeTokensPerSec.toFixed(1)}`);
      }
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

  if (vm.enabledLines.includes('activity')) {
    const actBits = formatActivitySummaryTokens(vm);
    const hasFail = vm.activity.summary.toolsFailed > 0 || vm.activity.summary.mcpsFailed > 0;
    if (actBits.length > 0) {
      parts.push(tmuxStyle(hasFail ? 'fg=yellow' : 'fg=colour245', actBits.join(' · '), colored));
    }
  } else {
    const allTokens = formatActivitySummaryTokens(vm);
    const filtered = allTokens.filter((tok) => {
      if (tok.startsWith('tools:')) return vm.enabledLines.includes('tools');
      if (tok.startsWith('skills:')) return vm.enabledLines.includes('skills');
      if (tok.startsWith('mcps:')) return vm.enabledLines.includes('mcps');
      if (tok.startsWith('agents:')) return vm.enabledLines.includes('agents');
      return false;
    });
    if (filtered.length > 0) {
      parts.push(tmuxStyle('fg=colour245', filtered.join(' · '), colored));
    }
  }

  if (parts.length === 0) return '';
  const sep = colored ? ' #[fg=colour240]|#[default] ' : ' | ';
  return parts.join(sep);
}
