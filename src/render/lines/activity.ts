import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { wrapOsc8Link } from '../file-link.ts';
import { resolveLineBudget } from '../pack-line.ts';

const MAX_INLINE_ACTIVITY_NAMES = 12;

export interface ActivityLineRenderOptions {
  readonly snapshotUri?: string | null;
}

export interface ActivitySummaryCategory {
  readonly kind: 'tools' | 'skills' | 'mcps' | 'agents';
  readonly header: string;
  readonly detailList: string | null;
  readonly hasRunning: boolean;
  readonly hasActive: boolean;
  readonly hasFailure: boolean;
}

export interface ActivitySummaryTokenOptions {
  readonly includeNames?: boolean;
}

function formatBoundedDetailList(
  entries: readonly string[],
  maxItems: number = MAX_INLINE_ACTIVITY_NAMES,
): string | null {
  if (entries.length === 0) return null;
  if (entries.length <= maxItems) return `(${entries.join(', ')})`;
  const shown = entries.slice(0, maxItems);
  return `(${shown.join(', ')}, +${entries.length - maxItems})`;
}

export function buildActivitySummaryCategories(vm: SnapshotViewModel): ActivitySummaryCategory[] {
  const s = vm.activity.summary;
  const categories: ActivitySummaryCategory[] = [];

  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const runTag = s.toolsRunning > 0 ? `*${s.toolsRunning}/` : '';
    const failTag = s.toolsFailed > 0 ? ` !${s.toolsFailed}` : '';
    const toolEntries = vm.activity.toolFrequencies.map((item) => {
      const prefix = item.runningCount > 0 ? '*' : item.failedCount > 0 ? '!' : '';
      const countPart = item.totalCount > 1 ? ` x${item.totalCount}` : '';
      return `${prefix}${item.name}${countPart}`;
    });
    categories.push({
      kind: 'tools',
      header: `tools:${runTag}${totalTools}${failTag}`,
      detailList: formatBoundedDetailList(toolEntries),
      hasRunning: s.toolsRunning > 0,
      hasActive: true,
      hasFailure: s.toolsFailed > 0,
    });
  }

  if (s.skillsLoaded > 0 || s.skillsInvoked > 0) {
    const inv = s.skillsInvoked > 0 ? `${s.skillsInvoked}/` : '';
    const skillEntries = vm.activity.skills
      .filter((item) => item.invokedCount > 0)
      .map((item) => `${item.name}${item.invokedCount > 1 ? ` x${item.invokedCount}` : ''}`);
    categories.push({
      kind: 'skills',
      header: `skills:${inv}${s.skillsLoaded}`,
      detailList: formatBoundedDetailList(skillEntries),
      hasRunning: false,
      hasActive: s.skillsInvoked > 0,
      hasFailure: false,
    });
  }

  if (s.mcpsMounted > 0 || s.mcpsInvoked > 0 || s.mcpsRunning > 0) {
    const inv = s.mcpsInvoked > 0 ? `${s.mcpsInvoked}/` : '';
    const failTag = s.mcpsFailed > 0 ? ` !${s.mcpsFailed}` : '';
    const mcpEntries = vm.activity.mcps
      .filter((item) => item.callCount > 0)
      .map((item) => {
        const prefix = item.status === 'running' ? '*' : item.failCount > 0 ? '!' : '';
        const countPart = item.callCount > 1 ? ` x${item.callCount}` : '';
        return `${prefix}${item.server}${countPart}`;
      });
    categories.push({
      kind: 'mcps',
      header: `mcps:${inv}${s.mcpsMounted}${failTag}`,
      detailList: formatBoundedDetailList(mcpEntries),
      hasRunning: s.mcpsRunning > 0,
      hasActive: s.mcpsInvoked > 0,
      hasFailure: s.mcpsFailed > 0,
    });
  }

  if (s.agentsTotal > 0) {
    const runTag = s.agentsRunning > 0 ? `*${s.agentsRunning}/` : '';
    categories.push({
      kind: 'agents',
      header: `agents:${runTag}${s.agentsTotal}`,
      detailList: null,
      hasRunning: s.agentsRunning > 0,
      hasActive: true,
      hasFailure: false,
    });
  }

  return categories;
}

export function formatActivitySummaryTokens(
  vm: SnapshotViewModel,
  options: ActivitySummaryTokenOptions = {},
): string[] {
  const includeNames = options.includeNames ?? false;
  return buildActivitySummaryCategories(vm).map((cat) =>
    includeNames && cat.detailList !== null ? `${cat.header} ${cat.detailList}` : cat.header,
  );
}

export function renderActivityLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: ActivityLineRenderOptions = {},
): string {
  const s = vm.activity.summary;
  const categories = buildActivitySummaryCategories(vm);
  const byKind = new Map(categories.map((cat) => [cat.kind, cat]));
  const parts: string[] = [];

  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const runTag = s.toolsRunning > 0 ? `${palette.cyan}*${s.toolsRunning}${palette.reset}/` : '';
    const failTag = s.toolsFailed > 0 ? ` ${palette.red}!${s.toolsFailed}${palette.reset}` : '';
    const detail = !vm.enabledLines.includes('tools') ? byKind.get('tools')?.detailList : null;
    const detailPart = detail ? ` ${palette.gray}${detail}${palette.reset}` : '';
    parts.push(
      `${palette.gray}tools${palette.reset} ${runTag}${palette.white}${totalTools}${palette.reset}${failTag}${detailPart}`,
    );
  }

  if (s.skillsLoaded > 0 || s.skillsInvoked > 0) {
    const inv = s.skillsInvoked > 0 ? `${palette.green}${s.skillsInvoked}${palette.reset}/` : '';
    const detail = !vm.enabledLines.includes('skills') ? byKind.get('skills')?.detailList : null;
    const detailPart = detail ? ` ${palette.gray}${detail}${palette.reset}` : '';
    parts.push(
      `${palette.gray}skills${palette.reset} ${inv}${palette.white}${s.skillsLoaded}${palette.reset}${detailPart}`,
    );
  }

  if (s.mcpsMounted > 0 || s.mcpsInvoked > 0 || s.mcpsRunning > 0) {
    const invColor = s.mcpsRunning > 0 ? palette.cyan : palette.green;
    const inv = s.mcpsInvoked > 0 ? `${invColor}${s.mcpsInvoked}${palette.reset}/` : '';
    const failTag = s.mcpsFailed > 0 ? ` ${palette.red}!${s.mcpsFailed}${palette.reset}` : '';
    const detail = !vm.enabledLines.includes('mcps') ? byKind.get('mcps')?.detailList : null;
    const detailPart = detail ? ` ${palette.gray}${detail}${palette.reset}` : '';
    parts.push(
      `${palette.gray}mcps${palette.reset} ${inv}${palette.white}${s.mcpsMounted}${palette.reset}${failTag}${detailPart}`,
    );
  }

  if (s.agentsTotal > 0) {
    const runTag = s.agentsRunning > 0 ? `${palette.magenta}*${s.agentsRunning}${palette.reset}/` : '';
    parts.push(`${palette.gray}agents${palette.reset} ${runTag}${palette.white}${s.agentsTotal}${palette.reset}`);
  }

  if (parts.length === 0) return '';
  const sep = ` ${palette.gray}·${palette.reset} `;
  let line = `${palette.gray}act${palette.reset} ${parts.join(sep)}`;
  const budget = resolveLineBudget(vm.config.termWidth);
  if (options.snapshotUri) {
    const tail = ` ${palette.gray}· ${wrapOsc8Link('snapshot', options.snapshotUri)}${palette.reset}`;
    if (visibleLen(line) + visibleLen(tail) <= budget) {
      line += tail;
    }
  }
  return truncateToWidth(line, budget);
}
