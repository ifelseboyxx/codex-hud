import type { LineModuleId } from '../../domain/schema.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { getAnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { formatOsc8Overflow } from '../file-link.ts';
import { renderActivityLines } from '../lines/activity.ts';
import { MAX_AGENT_JOB_ROWS, renderAgentJobLines, renderAgentJobSummary } from '../lines/agent-progress.ts';
import { renderAgentsLine } from '../lines/agents.ts';
import { renderIdentityLines } from '../lines/identity.ts';
import { renderMcpsLine } from '../lines/mcps.ts';
import { renderSkillsLine } from '../lines/skills.ts';
import { renderToolsLine } from '../lines/tools.ts';
import { renderUsageLines } from '../lines/usage.ts';
import { resolveLineBudget } from '../pack-line.ts';

export interface AnsiBarRenderOptions {
  readonly snapshotUri?: string | null;
  readonly singleLine?: boolean;
}

function renderAnsiBarLines(vm: SnapshotViewModel, options: AnsiBarRenderOptions = {}): string[] {
  const palette = getAnsiPalette(vm.config.resolvedColorMode);
  const snapshotUri = vm.config.osc8Links && options.snapshotUri ? options.snapshotUri : null;
  const formatOverflow =
    snapshotUri !== null ? (hidden: number): string => formatOsc8Overflow(hidden, snapshotUri, palette) : undefined;

  const renderByLine = (lineId: LineModuleId): string[] => {
    switch (lineId) {
      case 'identity':
        return renderIdentityLines(vm, palette);
      case 'usage':
        return renderUsageLines(vm, palette);
      case 'activity':
        return renderActivityLines(vm, palette, { snapshotUri });
      case 'tools': {
        const rendered = renderToolsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'skills': {
        const rendered = renderSkillsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'mcps': {
        const rendered = renderMcpsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
      case 'agents': {
        const rendered = renderAgentsLine(vm, palette, { formatOverflow });
        return rendered.length > 0 ? [rendered] : [];
      }
    }
  };

  const lines: string[] = [];
  for (const lineId of vm.enabledLines) {
    lines.push(...renderByLine(lineId));
  }
  return lines;
}

export function renderAnsiBar(vm: SnapshotViewModel, options: AnsiBarRenderOptions = {}): string {
  const lines = renderAnsiBarLines(vm, options);
  const palette = getAnsiPalette(vm.config.resolvedColorMode);
  const budget = resolveLineBudget(vm.config.termWidth);
  if (options.singleLine === true) {
    const separator = ` ${palette.gray}│${palette.reset} `;
    // Appended after the cut: a full frame already fills the row and would push every job off it.
    const jobs = renderAgentJobSummary(vm.agentJobs, palette, lines.length > 0 ? Math.floor(budget / 2) : budget);
    const frameBudget = jobs.length > 0 ? budget - visibleLen(jobs) - visibleLen(separator) : budget;
    const frame = truncateToWidth(lines.join(separator), frameBudget);
    return [frame, jobs].filter((part) => part.length > 0).join(separator);
  }
  return [...lines, ...renderAgentJobLines(vm.agentJobs, palette, budget, MAX_AGENT_JOB_ROWS)].join('\n');
}
