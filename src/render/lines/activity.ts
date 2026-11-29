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

export function formatInvokedTotal(invoked: number, total: number): string {
  return invoked > 0 ? `${invoked}/${total}` : `${total}`;
}

function formatBoundedDetailList(entries: readonly string[]): string | null {
  if (entries.length === 0) return null;
  if (entries.length <= MAX_INLINE_ACTIVITY_NAMES) return `(${entries.join(', ')})`;
  const shown = entries.slice(0, MAX_INLINE_ACTIVITY_NAMES);
  return `(${shown.join(', ')}, +${entries.length - MAX_INLINE_ACTIVITY_NAMES})`;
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
    const skillEntries = vm.activity.skills
      .filter((item) => item.invokedCount > 0)
      .map((item) => `${item.name}${item.invokedCount > 1 ? ` x${item.invokedCount}` : ''}`);
    categories.push({
      kind: 'skills',
      header: `skills:${formatInvokedTotal(s.skillsInvoked, s.skillsLoaded)}`,
      detailList: formatBoundedDetailList(skillEntries),
      hasRunning: false,
      hasActive: s.skillsInvoked > 0,
      hasFailure: false,
    });
  }

  if (s.mcpsMounted > 0 || s.mcpsInvoked > 0 || s.mcpsRunning > 0) {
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
      header: `mcps:${formatInvokedTotal(s.mcpsInvoked, s.mcpsMounted)}${failTag}`,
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

export function formatActivitySummaryTokens(vm: SnapshotViewModel): string[] {
  return buildActivitySummaryCategories(vm).map((cat) => cat.header);
}

function formatAnsiActivityCategory(cat: ActivitySummaryCategory, vm: SnapshotViewModel, palette: AnsiPalette): string {
  const s = vm.activity.summary;
  const detail = !vm.enabledLines.includes(cat.kind) ? cat.detailList : null;
  const detailPart = detail ? ` ${palette.gray}${detail}${palette.reset}` : '';

  if (cat.kind === 'tools') {
    const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
    const runTag = s.toolsRunning > 0 ? `${palette.cyan}*${s.toolsRunning}${palette.reset}/` : '';
    const failTag = s.toolsFailed > 0 ? ` ${palette.red}!${s.toolsFailed}${palette.reset}` : '';
    return `${palette.gray}tools${palette.reset} ${runTag}${palette.white}${totalTools}${palette.reset}${failTag}${detailPart}`;
  }
  if (cat.kind === 'skills') {
    const inv = s.skillsInvoked > 0 ? `${palette.green}${s.skillsInvoked}${palette.reset}/` : '';
    return `${palette.gray}skills${palette.reset} ${inv}${palette.white}${s.skillsLoaded}${palette.reset}${detailPart}`;
  }
  if (cat.kind === 'mcps') {
    const invColor = s.mcpsRunning > 0 ? palette.cyan : palette.green;
    const inv = s.mcpsInvoked > 0 ? `${invColor}${s.mcpsInvoked}${palette.reset}/` : '';
    const failTag = s.mcpsFailed > 0 ? ` ${palette.red}!${s.mcpsFailed}${palette.reset}` : '';
    return `${palette.gray}mcps${palette.reset} ${inv}${palette.white}${s.mcpsMounted}${palette.reset}${failTag}${detailPart}`;
  }
  const runTag = s.agentsRunning > 0 ? `${palette.magenta}*${s.agentsRunning}${palette.reset}/` : '';
  return `${palette.gray}agents${palette.reset} ${runTag}${palette.white}${s.agentsTotal}${palette.reset}`;
}

export function renderActivityLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: ActivityLineRenderOptions = {},
): string {
  const categories = buildActivitySummaryCategories(vm);
  if (categories.length === 0) return '';
  const parts = categories.map((cat) => formatAnsiActivityCategory(cat, vm, palette));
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
