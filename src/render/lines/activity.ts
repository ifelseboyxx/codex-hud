import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { wrapOsc8Link } from '../file-link.ts';
import { resolveLineBudget } from '../pack-line.ts';

const MAX_INLINE_ACTIVITY_NAMES = 12;

export interface ActivityLineRenderOptions {
  readonly snapshotUri?: string | null;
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
  readonly namedItems: readonly { readonly text: string; readonly status: 'running' | 'failed' | 'completed' }[];
  readonly overflowCount: number;
  readonly hasRunning: boolean;
  readonly hasActive: boolean;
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

function formatBoundedInlineEntries(entries: readonly string[]): {
  readonly detailList: string | null;
  readonly overflowCount: number;
} {
  if (entries.length === 0) return { detailList: null, overflowCount: 0 };
  if (entries.length <= MAX_INLINE_ACTIVITY_NAMES) {
    return { detailList: entries.join(', '), overflowCount: 0 };
  }
  const shown = entries.slice(0, MAX_INLINE_ACTIVITY_NAMES);
  const overflowCount = entries.length - MAX_INLINE_ACTIVITY_NAMES;
  return { detailList: `${shown.join(', ')}, (+${overflowCount})`, overflowCount };
}

export function buildActivitySummaryCategories(vm: SnapshotViewModel): ActivitySummaryCategory[] {
  const s = vm.activity.summary;
  const categories: ActivitySummaryCategory[] = [];

  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const allBadges: ActivityToolBadge[] = vm.activity.toolFrequencies.map((item) => ({
      name: item.name,
      count: item.totalCount,
      failedCount: item.failedCount,
      status: item.runningCount > 0 ? 'running' : item.failedCount > 0 ? 'failed' : 'completed',
    }));
    const shownBadges = allBadges.slice(0, MAX_INLINE_ACTIVITY_NAMES);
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
      namedItems: [],
      overflowCount,
      hasRunning: s.toolsRunning > 0,
      hasActive: true,
      hasFailure: s.toolsFailed > 0,
    });
  }

  if (s.skillsLoaded > 0 || s.skillsInvoked > 0) {
    const invokedSkills = vm.activity.skills.filter((item) => item.invokedCount > 0);
    const allNamed = invokedSkills.map((item) => ({
      text: `${item.name}${item.invokedCount > 1 ? ` ×${item.invokedCount}` : ''}`,
      status: 'completed' as const,
    }));
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed.map((n) => n.text));
    const countLabel = formatInvokedTotal(s.skillsInvoked, s.skillsLoaded);
    categories.push({
      kind: 'skills',
      header: s.skillsInvoked > 0 ? `✓ Skills (${countLabel})` : `Skills (${countLabel})`,
      detailList,
      toolBadges: [],
      namedItems: allNamed.slice(0, MAX_INLINE_ACTIVITY_NAMES),
      overflowCount,
      hasRunning: false,
      hasActive: s.skillsInvoked > 0,
      hasFailure: false,
    });
  }

  if (s.mcpsMounted > 0 || s.mcpsInvoked > 0 || s.mcpsRunning > 0) {
    const invokedMcps = vm.activity.mcps.filter((item) => item.callCount > 0);
    const allNamed = invokedMcps.map((item) => {
      const status: 'running' | 'failed' | 'completed' =
        item.status === 'running' ? 'running' : item.failCount > 0 ? 'failed' : 'completed';
      const prefix = status === 'running' ? '◐ ' : status === 'failed' ? '✗ ' : '';
      const countPart = item.callCount > 1 ? ` ×${item.callCount}` : '';
      return { text: `${prefix}${item.server}${countPart}`, status };
    });
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed.map((n) => n.text));
    const countLabel = formatInvokedTotal(s.mcpsInvoked, s.mcpsMounted);
    const leadIcon = s.mcpsRunning > 0 ? '◐ ' : s.mcpsFailed > 0 ? '✗ ' : s.mcpsInvoked > 0 ? '✓ ' : '';
    const failTag = s.mcpsFailed > 0 ? ` !${s.mcpsFailed}` : '';
    categories.push({
      kind: 'mcps',
      header: `${leadIcon}MCPs (${countLabel})${failTag}`,
      detailList,
      toolBadges: [],
      namedItems: allNamed.slice(0, MAX_INLINE_ACTIVITY_NAMES),
      overflowCount,
      hasRunning: s.mcpsRunning > 0,
      hasActive: s.mcpsInvoked > 0,
      hasFailure: s.mcpsFailed > 0,
    });
  }

  if (s.agentsTotal > 0) {
    const allNamed = vm.activity.agents.map((item) => {
      const status: 'running' | 'failed' | 'completed' =
        item.status === 'running' ? 'running' : item.status === 'failed' ? 'failed' : 'completed';
      const icon = status === 'running' ? '◐' : status === 'failed' ? '✗' : '✓';
      return { text: `${icon} ${item.name}`, status };
    });
    const { detailList, overflowCount } = formatBoundedInlineEntries(allNamed.map((n) => n.text));
    const runTag = s.agentsRunning > 0 ? `◐${s.agentsRunning}/` : '';
    categories.push({
      kind: 'agents',
      header: `Agents (${runTag}${s.agentsTotal})`,
      detailList,
      toolBadges: [],
      namedItems: allNamed.slice(0, MAX_INLINE_ACTIVITY_NAMES),
      overflowCount,
      hasRunning: s.agentsRunning > 0,
      hasActive: true,
      hasFailure: false,
    });
  }

  return categories;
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

function formatAnsiActivityCategory(cat: ActivitySummaryCategory, vm: SnapshotViewModel, palette: AnsiPalette): string {
  const inlineDetails = !vm.enabledLines.includes(cat.kind);
  const s = vm.activity.summary;

  if (cat.kind === 'tools') {
    if (inlineDetails && cat.toolBadges.length > 0) {
      const rendered = cat.toolBadges.map((b) => formatAnsiToolBadge(b, palette));
      if (cat.overflowCount > 0) rendered.push(`${palette.gray}(+${cat.overflowCount})${palette.reset}`);
      return rendered.join(` ${palette.gray}|${palette.reset} `);
    }
    const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
    const runTag = s.toolsRunning > 0 ? `${palette.cyan}◐${s.toolsRunning}${palette.reset}/` : '';
    const failTag = s.toolsFailed > 0 ? ` ${palette.red}!${s.toolsFailed}${palette.reset}` : '';
    return `${palette.gray}Tools${palette.reset} ${runTag}${palette.white}${totalTools}${palette.reset}${failTag}`;
  }
  if (cat.kind === 'skills') {
    const countLabel = formatInvokedTotal(s.skillsInvoked, s.skillsLoaded);
    const lead = s.skillsInvoked > 0 ? `${palette.green}✓${palette.reset} ` : '';
    const header = `${lead}${palette.white}Skills${palette.reset} ${palette.gray}(${countLabel})${palette.reset}`;
    if (inlineDetails && cat.detailList !== null) {
      return `${header}${palette.gray}:${palette.reset} ${palette.cyan}${cat.detailList}${palette.reset}`;
    }
    return header;
  }
  if (cat.kind === 'mcps') {
    const countLabel = formatInvokedTotal(s.mcpsInvoked, s.mcpsMounted);
    const lead =
      s.mcpsRunning > 0
        ? `${palette.yellow}◐${palette.reset} `
        : s.mcpsFailed > 0
          ? `${palette.red}✗${palette.reset} `
          : s.mcpsInvoked > 0
            ? `${palette.green}✓${palette.reset} `
            : '';
    const failTag = s.mcpsFailed > 0 ? ` ${palette.red}!${s.mcpsFailed}${palette.reset}` : '';
    const header = `${lead}${palette.white}MCPs${palette.reset} ${palette.gray}(${countLabel})${palette.reset}${failTag}`;
    if (inlineDetails && cat.detailList !== null) {
      return `${header}${palette.gray}:${palette.reset} ${palette.cyan}${cat.detailList}${palette.reset}`;
    }
    return header;
  }
  const runTag = s.agentsRunning > 0 ? `${palette.magenta}◐${s.agentsRunning}${palette.reset}/` : '';
  const header = `${palette.magenta}Agents${palette.reset} ${palette.gray}(${runTag}${palette.white}${s.agentsTotal}${palette.gray})${palette.reset}`;
  if (inlineDetails && cat.detailList !== null) {
    return `${header}${palette.gray}:${palette.reset} ${palette.magenta}${cat.detailList}${palette.reset}`;
  }
  return header;
}

export function renderActivityLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: ActivityLineRenderOptions = {},
): string {
  const categories = buildActivitySummaryCategories(vm);
  if (categories.length === 0) return '';
  const parts = categories.map((cat) => formatAnsiActivityCategory(cat, vm, palette));
  const sep = ` ${palette.gray}│${palette.reset} `;
  let line = parts.join(sep);
  const budget = resolveLineBudget(vm.config.termWidth);
  if (options.snapshotUri) {
    const tail = ` ${palette.gray}· ${wrapOsc8Link('snapshot', options.snapshotUri)}${palette.reset}`;
    if (visibleLen(line) + visibleLen(tail) <= budget) {
      line += tail;
    }
  }
  return truncateToWidth(line, budget);
}
