import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { getAnsiPalette, renderProgressBar, truncateToWidth } from '../ansi.ts';
import { formatQuotaWindowPlain } from '../lines/usage.ts';

export type InspectorTab = 'overview' | 'tools' | 'skills' | 'mcps' | 'agents';
export const INSPECTOR_TABS: readonly InspectorTab[] = ['overview', 'tools', 'skills', 'mcps', 'agents'];

export interface InspectorRenderOptions {
  readonly activeTab?: InspectorTab;
  readonly scrollOffset?: number;
  readonly maxRows?: number;
  readonly interactiveHint?: boolean;
  readonly snapshotFilePath?: string | null;
}

function renderRule(width: number, gray: string, reset: string): string {
  return `${gray}${'─'.repeat(Math.max(12, Math.min(width - 1, 96)))}${reset}`;
}

function renderSectionLines(vm: SnapshotViewModel, tab: InspectorTab): string[] {
  const p = getAnsiPalette(vm.config.resolvedColorMode);
  const lines: string[] = [];
  const hasActivity = vm.enabledLines.includes('activity');
  const showTools = tab === 'tools' || (tab === 'overview' && (hasActivity || vm.enabledLines.includes('tools')));
  const showSkills = tab === 'skills' || (tab === 'overview' && (hasActivity || vm.enabledLines.includes('skills')));
  const showMcps = tab === 'mcps' || (tab === 'overview' && (hasActivity || vm.enabledLines.includes('mcps')));
  const showAgents = tab === 'agents' || (tab === 'overview' && (hasActivity || vm.enabledLines.includes('agents')));

  if (showTools) {
    lines.push(`${p.bold}${p.white}Tools (${vm.activity.tools.length})${p.reset}`);
    if (vm.activity.tools.length === 0) {
      lines.push(`  ${p.gray}(none)${p.reset}`);
    } else {
      for (const item of vm.activity.tools) {
        const dur = item.durationMs !== null ? ` · ${formatDurationMs(item.durationMs)}` : '';
        const tgt = item.target !== null ? ` (${item.target})` : '';
        const cnt = item.count > 1 ? ` x${item.count}` : '';
        lines.push(`  ${p.cyan}[${item.status}]${p.reset} ${item.name}${tgt}${cnt}${dur}`);
      }
    }
  }

  if (showSkills) {
    const skillCount =
      vm.activity.summary.skillsInvoked > 0
        ? `${vm.activity.summary.skillsInvoked}/${vm.activity.skills.length}`
        : `${vm.activity.skills.length}`;
    lines.push(`${p.bold}${p.white}Skills (${skillCount})${p.reset}`);
    if (vm.activity.skills.length === 0) {
      lines.push(`  ${p.gray}(none)${p.reset}`);
    } else {
      for (const item of vm.activity.skills) {
        lines.push(`  ${p.green}[${item.source}]${p.reset} ${item.name} · calls:${item.invokedCount}`);
      }
    }
  }

  if (showMcps) {
    const mcpCount =
      vm.activity.summary.mcpsInvoked > 0
        ? `${vm.activity.summary.mcpsInvoked}/${vm.activity.mcps.length}`
        : `${vm.activity.mcps.length}`;
    lines.push(`${p.bold}${p.white}MCPs (${mcpCount})${p.reset}`);
    if (vm.activity.mcps.length === 0) {
      lines.push(`  ${p.gray}(none)${p.reset}`);
    } else {
      for (const item of vm.activity.mcps) {
        const call = item.tool !== null ? `${item.server}:${item.tool}` : item.server;
        const fails = item.failCount > 0 ? ` · fails:${item.failCount}` : '';
        lines.push(`  ${p.magenta}[${item.status}]${p.reset} ${call} · calls:${item.callCount}${fails}`);
      }
    }
  }

  if (showAgents) {
    lines.push(`${p.bold}${p.white}Agents (${vm.activity.agents.length})${p.reset}`);
    if (vm.activity.agents.length === 0) {
      lines.push(`  ${p.gray}(none)${p.reset}`);
    } else {
      for (const item of vm.activity.agents) {
        const role = item.role !== null ? ` (${item.role})` : '';
        const model = item.model !== null ? ` · ${item.model}` : '';
        lines.push(`  ${p.blue}[${item.status}]${p.reset} ${item.name}${role}${model}`);
      }
    }
  }
  return lines;
}

export function renderInspectorFrame(vm: SnapshotViewModel, options: InspectorRenderOptions = {}): string {
  const p = getAnsiPalette(vm.config.resolvedColorMode);
  const width = Math.max(40, vm.config.termWidth);
  const tab = options.activeTab ?? 'overview';
  const out: string[] = [];

  const headerTitle = vm.title ?? vm.cwdBasename ?? 'codex-hud';
  out.push(
    truncateToWidth(
      `${p.bold}${p.cyan}codex-hud${p.reset} ${p.gray}│${p.reset} ${p.white}${headerTitle}${p.reset} ${p.gray}[${vm.source}:${vm.runState}]${p.reset}`,
      width - 1,
    ),
  );
  if (vm.threadId !== null || vm.cwd !== null) {
    const threadPart = vm.threadId !== null ? `thread:${vm.threadId}` : '';
    const cwdPart = vm.cwd !== null ? `cwd:${vm.cwd}` : '';
    out.push(truncateToWidth(`${p.gray}${[threadPart, cwdPart].filter(Boolean).join(' · ')}${p.reset}`, width - 1));
  }
  out.push(renderRule(width, p.gray, p.reset));

  const hasIdentity = vm.enabledLines.includes('identity');
  const hasUsage = vm.enabledLines.includes('usage');
  const segs = vm.enabledSegments;

  if (hasIdentity && (segs.has('model') || segs.has('git'))) {
    const idParts: string[] = [];
    if (segs.has('model')) {
      const modelName = vm.model.name ?? 'idle';
      const modelMeta = [vm.model.effort, vm.model.serviceTier, vm.model.mode].filter((v): v is string => v !== null);
      const modelLine = modelMeta.length > 0 ? `${modelName} (${modelMeta.join(' · ')})` : modelName;
      idParts.push(`${p.cyan}Model:${p.reset} ${modelLine}`);
    }
    if (segs.has('git') && vm.git !== null) {
      idParts.push(`git:${vm.git.summary}`);
    }
    if (idParts.length > 0) {
      out.push(truncateToWidth(idParts.join(' │ '), width - 1));
    }
  }

  const ctxPct = vm.context.usedPercent !== null ? Math.round(vm.context.usedPercent) : null;
  if (hasUsage && segs.has('context') && ctxPct !== null) {
    const bar = renderProgressBar(ctxPct, p, 12);
    const tok =
      vm.context.usedTokens !== null && vm.context.effectiveWindow !== null
        ? ` (${formatCompactTokens(vm.context.usedTokens)}/${formatCompactTokens(vm.context.effectiveWindow)})`
        : '';
    const cmp = vm.context.compactionCount > 0 ? ` · compactions:${vm.context.compactionCount}` : '';
    out.push(truncateToWidth(`${p.cyan}Context:${p.reset} ${bar} ${ctxPct}%${tok}${cmp}`, width - 1));
  }

  if (hasUsage && segs.has('quota') && vm.quota !== null && vm.quota.windows.length > 0) {
    const qText = vm.quota.windows.map(formatQuotaWindowPlain).join(' · ');
    const staleTag = vm.quota.isStale ? ' [stale]' : '';
    out.push(truncateToWidth(`${p.cyan}Quota:${p.reset} ${qText}${staleTag}`, width - 1));
  }

  if (hasUsage && segs.has('cost') && vm.cost !== null) {
    out.push(truncateToWidth(`${p.cyan}Cost:${p.reset} ${vm.cost.formatted}`, width - 1));
  }

  const perfBits: string[] = [];
  if (hasUsage && segs.has('perf')) {
    if (vm.performance.cache.hitPercent !== null) {
      const tag = vm.performance.cache.isCumulativeFallback ? '~' : '';
      perfBits.push(`cache ${tag}${Math.round(vm.performance.cache.hitPercent)}%`);
    }
    if (vm.performance.lastTurnTtftMs !== null) {
      perfBits.push(`ttft ${formatDurationMs(vm.performance.lastTurnTtftMs)}`);
    }
    if (vm.performance.decodeTokensPerSec !== null) {
      perfBits.push(`decode ${vm.performance.decodeTokensPerSec.toFixed(1)} tok/s`);
    }
  }
  if (perfBits.length > 0) {
    out.push(truncateToWidth(`${p.cyan}Telemetry:${p.reset} ${perfBits.join(' · ')}`, width - 1));
  }

  if (hasUsage && segs.has('badges') && vm.badges.length > 0) {
    const badgeStr = vm.badges.map((b) => `[${b.label}]`).join(' ');
    out.push(truncateToWidth(`${p.yellow}Alerts:${p.reset} ${badgeStr}`, width - 1));
  }

  out.push(renderRule(width, p.gray, p.reset));

  const tabBar = INSPECTOR_TABS.map((t) =>
    t === tab ? `${p.bold}${p.cyan}[${t}]${p.reset}` : `${p.gray}${t}${p.reset}`,
  ).join('  ');
  out.push(tabBar);

  const body = renderSectionLines(vm, tab);
  const footerRows = (options.snapshotFilePath ? 1 : 0) + (options.interactiveHint ? 1 : 0);
  const maxBodyRows =
    options.maxRows !== undefined ? Math.max(0, options.maxRows - out.length - footerRows) : body.length;
  const maxScroll = Math.max(0, body.length - maxBodyRows);
  const scroll = Math.min(Math.max(0, options.scrollOffset ?? 0), maxScroll);
  const sliced = body.slice(scroll, scroll + maxBodyRows);
  for (const row of sliced) {
    out.push(truncateToWidth(row, width - 1));
  }

  if (options.snapshotFilePath) {
    out.push(truncateToWidth(`${p.gray}Snapshot: ${options.snapshotFilePath}${p.reset}`, width - 1));
  }
  if (options.interactiveHint) {
    out.push(
      truncateToWidth(
        `${p.gray}Keys: [1-5/Tab] switch tab  [j/k] scroll  [r] refresh  [q/Esc] quit${p.reset}`,
        width - 1,
      ),
    );
  }
  return out.join('\n');
}
