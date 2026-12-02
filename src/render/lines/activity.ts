import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { wrapOsc8Link } from '../file-link.ts';
import { resolveLineBudget } from '../pack-line.ts';

export const MAX_PLAIN_SUMMARY_INLINE_ITEMS: number = 12;

export interface ActivityLineRenderOptions {
  readonly snapshotUri?: string | null;
}

export interface ActivitySummaryOptions {
  readonly maxInlineItems?: number;
}

export interface ActivitySummaryCategory {
  readonly kind: 'skills' | 'mcps' | 'agents';
  readonly header: string;
  readonly detailList: string | null;
  readonly displayCount: number;
  readonly hasRunning: boolean;
  readonly hasFailure: boolean;
}

export interface FormattedToolFrequencies {
  readonly entries: readonly string[];
  readonly overflowCount: number;
  readonly hasFailure: boolean;
}

export function formatInvokedTotal(invoked: number, total: number): string {
  return invoked > 0 ? `${invoked}/${total}` : `${total}`;
}

export function formatToolFrequencyLabels(vm: SnapshotViewModel, maxItems?: number): FormattedToolFrequencies {
  const cap = Math.max(1, maxItems ?? vm.config.maxItemsPerLine);
  const all = vm.activity.toolFrequencies;
  const shown = all.slice(0, cap).map((item) => {
    const status = item.runningCount > 0 ? 'running' : item.failedCount > 0 ? 'failed' : 'completed';
    const icon = status === 'running' ? '◐' : status === 'failed' ? '✗' : '✓';
    const showFail = item.failedCount > 0 && !(status === 'failed' && item.failedCount === item.totalCount);
    const failPart = showFail ? ` (!${item.failedCount})` : '';
    return `${icon} ${item.name} ×${item.totalCount}${failPart}`;
  });
  return {
    entries: shown,
    overflowCount: Math.max(0, all.length - shown.length),
    hasFailure: vm.activity.summary.toolsFailed > 0,
  };
}

function formatBoundedInlineEntries(entries: readonly string[], maxItems: number): string | null {
  if (entries.length === 0) return null;
  if (entries.length <= maxItems) return entries.join(', ');
  const shown = entries.slice(0, maxItems);
  const overflowCount = entries.length - maxItems;
  return `${shown.join(', ')}, (+${overflowCount})`;
}

function extCategoryAttentionRank(cat: ActivitySummaryCategory): number {
  if (cat.hasRunning && cat.hasFailure) return 0;
  if (cat.hasRunning) return 1;
  if (cat.hasFailure) return 2;
  return 3;
}

function extCategoryBaseRank(kind: ActivitySummaryCategory['kind']): number {
  if (kind === 'skills') return 0;
  if (kind === 'mcps') return 1;
  return 2;
}

export function buildActivitySummaryCategories(
  vm: SnapshotViewModel,
  options: ActivitySummaryOptions = {},
): ActivitySummaryCategory[] {
  const s = vm.activity.summary;
  const maxItems = Math.max(1, options.maxInlineItems ?? vm.config.maxItemsPerLine);
  const extCategories: ActivitySummaryCategory[] = [];

  if (s.agentsTotal > 0) {
    const allNamed = vm.activity.agents.map((item) => {
      const icon = item.status === 'running' ? '◐' : item.status === 'failed' ? '✗' : '✓';
      return `${icon} ${item.name}`;
    });
    const detailList = formatBoundedInlineEntries(allNamed, maxItems);
    const leadIcon = s.agentsRunning > 0 ? '◐ ' : s.agentsFailed > 0 ? '✗ ' : '✓ ';
    const countLabel = s.agentsRunning > 0 ? `${s.agentsRunning}/${s.agentsTotal}` : `${s.agentsTotal}`;
    extCategories.push({
      kind: 'agents',
      header: `${leadIcon}Agents (${countLabel})`,
      detailList,
      displayCount: s.agentsTotal,
      hasRunning: s.agentsRunning > 0,
      hasFailure: s.agentsFailed > 0,
    });
  }

  if (vm.activity.mcps.length > 0) {
    const allNamed = vm.activity.mcps.map((item) => {
      const prefix = item.status === 'running' ? '◐ ' : item.failCount > 0 ? '✗ ' : '';
      const countPart = item.callCount > 1 ? ` ×${item.callCount}` : '';
      return `${prefix}${item.server}${countPart}`;
    });
    const detailList = formatBoundedInlineEntries(allNamed, maxItems);
    const mcpCount = vm.activity.mcps.length;
    const leadIcon = s.mcpsRunning > 0 ? '◐ ' : s.mcpsFailed > 0 ? '✗ ' : '✓ ';
    const failTag = s.mcpsFailed > 0 ? ` !${s.mcpsFailed}` : '';
    extCategories.push({
      kind: 'mcps',
      header: `${leadIcon}MCPs (${mcpCount})${failTag}`,
      detailList,
      displayCount: mcpCount,
      hasRunning: s.mcpsRunning > 0,
      hasFailure: s.mcpsFailed > 0,
    });
  }

  if (s.skillsInvoked > 0) {
    const invokedSkills = vm.activity.skills.filter((item) => item.invokedCount > 0);
    const allNamed = invokedSkills.map(
      (item) => `${item.name}${item.invokedCount > 1 ? ` ×${item.invokedCount}` : ''}`,
    );
    const detailList = formatBoundedInlineEntries(allNamed, maxItems);
    extCategories.push({
      kind: 'skills',
      header: `✓ Skills (${s.skillsInvoked})`,
      detailList,
      displayCount: s.skillsInvoked,
      hasRunning: false,
      hasFailure: false,
    });
  }

  extCategories.sort((a, b) => {
    const attDiff = extCategoryAttentionRank(a) - extCategoryAttentionRank(b);
    if (attDiff !== 0) return attDiff;
    return extCategoryBaseRank(a.kind) - extCategoryBaseRank(b.kind);
  });

  return extCategories;
}

function formatAnsiLeadIcon(cat: ActivitySummaryCategory, palette: AnsiPalette): string {
  if (cat.hasRunning) return `${palette.yellow}◐${palette.reset} `;
  if (cat.hasFailure) return `${palette.red}✗${palette.reset} `;
  return `${palette.green}✓${palette.reset} `;
}

function formatAnsiActivityCategory(cat: ActivitySummaryCategory, vm: SnapshotViewModel, palette: AnsiPalette): string {
  const inlineDetails = !vm.enabledLines.includes(cat.kind);
  const s = vm.activity.summary;
  const lead = formatAnsiLeadIcon(cat, palette);
  if (cat.kind === 'skills') {
    const header = `${lead}${palette.white}Skills${palette.reset} ${palette.gray}(${cat.displayCount})${palette.reset}`;
    if (inlineDetails && cat.detailList !== null) {
      return `${header}${palette.gray}:${palette.reset} ${palette.cyan}${cat.detailList}${palette.reset}`;
    }
    return header;
  }
  if (cat.kind === 'mcps') {
    const failTag = s.mcpsFailed > 0 ? ` ${palette.red}!${s.mcpsFailed}${palette.reset}` : '';
    const header = `${lead}${palette.white}MCPs${palette.reset} ${palette.gray}(${cat.displayCount})${palette.reset}${failTag}`;
    if (inlineDetails && cat.detailList !== null) {
      return `${header}${palette.gray}:${palette.reset} ${palette.cyan}${cat.detailList}${palette.reset}`;
    }
    return header;
  }
  const countPart =
    s.agentsRunning > 0
      ? `${palette.magenta}${s.agentsRunning}${palette.gray}/${palette.white}${cat.displayCount}`
      : `${palette.white}${cat.displayCount}`;
  const header = `${lead}${palette.magenta}Agents${palette.reset} ${palette.gray}(${countPart}${palette.gray})${palette.reset}`;
  if (inlineDetails && cat.detailList !== null) {
    return `${header}${palette.gray}:${palette.reset} ${palette.magenta}${cat.detailList}${palette.reset}`;
  }
  return header;
}

function attachSnapshotTail(
  line: string,
  snapshotUri: string | null | undefined,
  budget: number,
  p: AnsiPalette,
): string {
  if (!snapshotUri) return truncateToWidth(line, budget);
  const tail = ` ${p.gray}· ${wrapOsc8Link('snapshot', snapshotUri)}${p.reset}`;
  const next = visibleLen(line) + visibleLen(tail) <= budget ? `${line}${tail}` : line;
  return truncateToWidth(next, budget);
}

export function renderActivityLines(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: ActivityLineRenderOptions = {},
): string[] {
  const categories = buildActivitySummaryCategories(vm);
  if (categories.length === 0) return [];
  const sep = ` ${palette.gray}│${palette.reset} `;
  const budget = resolveLineBudget(vm.config.termWidth);
  const line = categories.map((cat) => formatAnsiActivityCategory(cat, vm, palette)).join(sep);
  return [attachSnapshotTail(line, options.snapshotUri, budget, palette)];
}
