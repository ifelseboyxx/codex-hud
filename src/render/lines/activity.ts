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

export interface ActivityToolBadge {
  readonly name: string;
  readonly count: number;
  readonly failedCount: number;
  readonly status: 'running' | 'failed' | 'completed';
}

export interface ActivitySummaryCategory {
  readonly kind: 'tools' | 'skills' | 'mcps' | 'agents';
  readonly header: string;
  readonly detailList: string | null;
  readonly toolBadges: readonly ActivityToolBadge[];
  readonly overflowCount: number;
  readonly displayCount: number;
  readonly hasRunning: boolean;
  readonly hasFailure: boolean;
}

export function formatInvokedTotal(invoked: number, total: number): string {
  return invoked > 0 ? `${invoked}/${total}` : `${total}`;
}

export function shouldShowToolFailCount(item: ActivityToolBadge): boolean {
  return item.failedCount > 0 && !(item.status === 'failed' && item.failedCount === item.count);
}

function formatToolBadgePlain(item: ActivityToolBadge): string {
  const icon = item.status === 'running' ? '◐' : item.status === 'failed' ? '✗' : '✓';
  const countPart = ` ×${item.count}`;
  const failPart = shouldShowToolFailCount(item) ? ` (!${item.failedCount})` : '';
  return `${icon} ${item.name}${countPart}${failPart}`;
}

function formatBoundedInlineEntries(
  entries: readonly string[],
  maxItems: number,
): {
  readonly detailList: string | null;
  readonly overflowCount: number;
} {
  if (entries.length === 0) return { detailList: null, overflowCount: 0 };
  if (entries.length <= maxItems) {
    return { detailList: entries.join(', '), overflowCount: 0 };
  }
  const shown = entries.slice(0, maxItems);
  const overflowCount = entries.length - maxItems;
  return { detailList: `${shown.join(', ')}, (+${overflowCount})`, overflowCount };
}

function extCategoryAttentionRank(cat: ActivitySummaryCategory): number {
  if (cat.hasRunning && cat.hasFailure) return 0;
  if (cat.hasRunning) return 1;
  if (cat.hasFailure) return 2;
  return 3;
}

function extCategoryBaseRank(kind: ActivitySummaryCategory['kind']): number {
  if (kind === 'agents') return 0;
  if (kind === 'skills') return 1;
  return 2;
}

export function buildActivitySummaryCategories(
  vm: SnapshotViewModel,
  options: ActivitySummaryOptions = {},
): ActivitySummaryCategory[] {
  const s = vm.activity.summary;
  const maxItems = Math.max(1, options.maxInlineItems ?? vm.config.maxItemsPerLine);
  const categories: ActivitySummaryCategory[] = [];
  const extCategories: ActivitySummaryCategory[] = [];

  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const allBadges: ActivityToolBadge[] = vm.activity.toolFrequencies.map((item) => ({
      name: item.name,
      count: item.totalCount,
      failedCount: item.failedCount,
      status: item.runningCount > 0 ? 'running' : item.failedCount > 0 ? 'failed' : 'completed',
    }));
    const shownBadges = allBadges.slice(0, maxItems);
    const overflowCount = Math.max(0, allBadges.length - shownBadges.length);
    const plainParts = shownBadges.map(formatToolBadgePlain);
    if (overflowCount > 0) plainParts.push(`(+${overflowCount})`);
    const runTag = s.toolsRunning > 0 ? `◐${s.toolsRunning}/` : '';
    const failTag = s.toolsFailed > 0 ? ` !${s.toolsFailed}` : '';
    categories.push({
      kind: 'tools',
      header: `tools:${runTag}${totalTools}${failTag}`,
      detailList: plainParts.length > 0 ? plainParts.join(' | ') : null,
      toolBadges: shownBadges,
      overflowCount,
      displayCount: totalTools,
      hasRunning: s.toolsRunning > 0,
      hasFailure: s.toolsFailed > 0,
    });
  }

  if (s.agentsTotal > 0) {
    const allNamed = vm.activity.agents.map((item) => {
      const icon = item.status === 'running' ? '◐' : item.status === 'failed' ? '✗' : '✓';
      return `${icon} ${item.name}`;
    });
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed, maxItems);
    const leadIcon = s.agentsRunning > 0 ? '◐ ' : s.agentsFailed > 0 ? '✗ ' : '✓ ';
    const countLabel = s.agentsRunning > 0 ? `${s.agentsRunning}/${s.agentsTotal}` : `${s.agentsTotal}`;
    extCategories.push({
      kind: 'agents',
      header: `${leadIcon}Agents (${countLabel})`,
      detailList,
      toolBadges: [],
      overflowCount,
      displayCount: s.agentsTotal,
      hasRunning: s.agentsRunning > 0,
      hasFailure: s.agentsFailed > 0,
    });
  }

  if (s.mcpsInvoked > 0 || s.mcpsRunning > 0) {
    const invokedMcps = vm.activity.mcps.filter((item) => item.callCount > 0 || item.status === 'running');
    const allNamed = invokedMcps.map((item) => {
      const prefix = item.status === 'running' ? '◐ ' : item.failCount > 0 ? '✗ ' : '';
      const countPart = item.callCount > 1 ? ` ×${item.callCount}` : '';
      return `${prefix}${item.server}${countPart}`;
    });
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed, maxItems);
    const mcpCount = invokedMcps.length;
    const leadIcon = s.mcpsRunning > 0 ? '◐ ' : s.mcpsFailed > 0 ? '✗ ' : '✓ ';
    const failTag = s.mcpsFailed > 0 ? ` !${s.mcpsFailed}` : '';
    extCategories.push({
      kind: 'mcps',
      header: `${leadIcon}MCPs (${mcpCount})${failTag}`,
      detailList,
      toolBadges: [],
      overflowCount,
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
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed, maxItems);
    extCategories.push({
      kind: 'skills',
      header: `✓ Skills (${s.skillsInvoked})`,
      detailList,
      toolBadges: [],
      overflowCount,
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

  return [...categories, ...extCategories];
}

function formatAnsiToolBadge(item: ActivityToolBadge, p: AnsiPalette): string {
  const icon =
    item.status === 'running'
      ? `${p.yellow}◐${p.reset}`
      : item.status === 'failed'
        ? `${p.red}✗${p.reset}`
        : `${p.green}✓${p.reset}`;
  const nameCol = item.status === 'running' ? p.cyan : item.status === 'failed' ? p.red : p.white;
  const failPart = shouldShowToolFailCount(item) ? ` ${p.red}(!${item.failedCount})${p.reset}` : '';
  return `${icon} ${nameCol}${item.name}${p.reset} ${p.gray}×${item.count}${p.reset}${failPart}`;
}

function formatAnsiLeadIcon(cat: ActivitySummaryCategory, palette: AnsiPalette): string {
  if (cat.hasRunning) return `${palette.yellow}◐${palette.reset} `;
  if (cat.hasFailure) return `${palette.red}✗${palette.reset} `;
  return `${palette.green}✓${palette.reset} `;
}

function formatAnsiActivityCategory(cat: ActivitySummaryCategory, vm: SnapshotViewModel, palette: AnsiPalette): string {
  const inlineDetails = !vm.enabledLines.includes(cat.kind);
  const s = vm.activity.summary;

  if (cat.kind === 'tools') {
    if (inlineDetails && cat.toolBadges.length > 0) {
      const rendered = cat.toolBadges.map((b) => formatAnsiToolBadge(b, palette));
      if (cat.overflowCount > 0) rendered.push(`${palette.gray}(+${cat.overflowCount})${palette.reset}`);
      return rendered.join(` ${palette.gray}|${palette.reset} `);
    }
    const runTag = s.toolsRunning > 0 ? `${palette.cyan}◐${s.toolsRunning}${palette.reset}/` : '';
    const failTag = s.toolsFailed > 0 ? ` ${palette.red}!${s.toolsFailed}${palette.reset}` : '';
    return `${palette.gray}Tools${palette.reset} ${runTag}${palette.white}${cat.displayCount}${palette.reset}${failTag}`;
  }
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
  const hasInlineDetails = categories.some((cat) => !vm.enabledLines.includes(cat.kind));

  if (!hasInlineDetails) {
    const line = categories.map((cat) => formatAnsiActivityCategory(cat, vm, palette)).join(sep);
    return [attachSnapshotTail(line, options.snapshotUri, budget, palette)];
  }

  const lines: string[] = [];
  const toolsCat = categories.find((cat) => cat.kind === 'tools');
  const extCats = categories.filter((cat) => cat.kind !== 'tools');
  if (toolsCat !== undefined) {
    lines.push(formatAnsiActivityCategory(toolsCat, vm, palette));
  }
  if (extCats.length > 0) {
    lines.push(extCats.map((cat) => formatAnsiActivityCategory(cat, vm, palette)).join(sep));
  }
  return lines.map((line, idx) =>
    idx === lines.length - 1
      ? attachSnapshotTail(line, options.snapshotUri, budget, palette)
      : truncateToWidth(line, budget),
  );
}
