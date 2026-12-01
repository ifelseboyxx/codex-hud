/* @host-contract
 * Activity & detail line UiTree builders for Codex CLI MCP Statusline (docs/host-contracts.md §1):
 * - Emits pure nested text nodes (no nested row containers) so baseline v1 multi-line `text`
 *   containers keep all rows inside one `PreparedText` stream with exact inter-span spacing.
 */
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import {
  type ActivitySummaryCategory,
  type ActivityToolBadge,
  buildActivitySummaryCategories,
  shouldShowToolFailCount,
} from '../lines/activity.ts';
import { createUiTextNode, type UiTreeColor, type UiTreeNode } from './mcp-uitree-caps.ts';

function buildToolBadgeNode(item: ActivityToolBadge): UiTreeNode {
  const icon = item.status === 'running' ? '◐' : item.status === 'failed' ? '✗' : '✓';
  const iconColor: UiTreeColor = item.status === 'running' ? 'yellow' : item.status === 'failed' ? 'red' : 'green';
  const nameNode: UiTreeNode =
    item.status === 'completed'
      ? item.name
      : createUiTextNode(item.name, { color: item.status === 'running' ? 'cyan' : 'red' });
  const children: UiTreeNode[] = [
    createUiTextNode(`${icon} `, { color: iconColor }),
    nameNode,
    createUiTextNode(` ×${item.count}`, { color: 'status-metadata' }),
  ];
  if (shouldShowToolFailCount(item)) {
    children.push(createUiTextNode(` (!${item.failedCount})`, { color: 'red' }));
  }
  return { type: 'text', children };
}

function buildToolsCategoryNode(cat: ActivitySummaryCategory): UiTreeNode | null {
  if (cat.toolBadges.length === 0) return null;
  const children: UiTreeNode[] = [];
  for (let i = 0; i < cat.toolBadges.length; i += 1) {
    const badge = cat.toolBadges[i];
    if (!badge) continue;
    if (i > 0) children.push(createUiTextNode(' | ', { color: 'status-metadata' }));
    children.push(buildToolBadgeNode(badge));
  }
  if (cat.overflowCount > 0) {
    children.push(createUiTextNode(` | (+${cat.overflowCount})`, { color: 'status-metadata' }));
  }
  return { type: 'text', children };
}

function buildNamedCategoryNode(cat: ActivitySummaryCategory): UiTreeNode {
  const leadColor: UiTreeColor = cat.hasRunning
    ? 'yellow'
    : cat.hasFailure
      ? 'red'
      : cat.kind === 'agents'
        ? 'magenta'
        : 'green';
  if (cat.detailList === null) {
    return createUiTextNode(cat.header, { color: leadColor });
  }
  const detailColor: UiTreeColor = cat.kind === 'agents' ? 'magenta' : 'cyan';
  return {
    type: 'text',
    children: [
      createUiTextNode(`${cat.header}: `, { color: leadColor }),
      createUiTextNode(cat.detailList, { color: detailColor }),
    ],
  };
}

export function buildActivityRows(vm: SnapshotViewModel, maxInlineItems?: number): UiTreeNode[][] {
  const cats = buildActivitySummaryCategories(vm, { maxInlineItems });
  const toolsRow: UiTreeNode[] = [];
  const otherRow: UiTreeNode[] = [];
  for (const cat of cats) {
    if (cat.kind === 'tools') {
      const node = buildToolsCategoryNode(cat);
      if (node !== null) toolsRow.push(node);
    } else {
      otherRow.push(buildNamedCategoryNode(cat));
    }
  }
  const rows: UiTreeNode[][] = [];
  if (toolsRow.length > 0) rows.push(toolsRow);
  if (otherRow.length > 0) rows.push(otherRow);
  return rows;
}

function formatDetailGroup(
  label: string,
  entries: readonly string[],
  totalCount: number,
  cap: number,
  color: UiTreeColor = 'status-metadata',
): UiTreeNode[] {
  if (entries.length === 0) return [];
  const more = totalCount > cap ? ` (+${totalCount - cap})` : '';
  return [createUiTextNode(`${label}: ${entries.join(', ')}${more}`, { color })];
}

export function buildDetailLineChildren(
  vm: SnapshotViewModel,
  lineId: 'tools' | 'skills' | 'mcps' | 'agents',
  maxInlineItems?: number,
): UiTreeNode[] {
  const cap = Math.max(1, maxInlineItems ?? vm.config.maxItemsPerLine);
  if (lineId === 'tools') {
    const shown = vm.activity.toolFrequencies.slice(0, cap).map((t) => {
      const badge: ActivityToolBadge = {
        name: t.name,
        count: t.totalCount,
        failedCount: t.failedCount,
        status: t.runningCount > 0 ? 'running' : t.failedCount > 0 ? 'failed' : 'completed',
      };
      const icon = badge.status === 'running' ? '◐ ' : badge.status === 'failed' ? '✗ ' : '✓ ';
      const failPart = shouldShowToolFailCount(badge) ? ` (!${badge.failedCount})` : '';
      return `${icon}${badge.name} ×${badge.count}${failPart}`;
    });
    return formatDetailGroup('Tools', shown, vm.activity.toolFrequencies.length, cap);
  }
  if (lineId === 'skills') {
    const activeSkills = vm.activity.skills.filter((s) => s.invokedCount > 0);
    const shown = activeSkills.slice(0, cap).map((s) => `${s.name}${s.invokedCount > 1 ? ` ×${s.invokedCount}` : ''}`);
    return formatDetailGroup('Skills', shown, activeSkills.length, cap);
  }
  if (lineId === 'mcps') {
    const activeMcps = vm.activity.mcps.filter((m) => m.callCount > 0 || m.status === 'running');
    const shown = activeMcps
      .slice(0, cap)
      .map(
        (m) =>
          `${m.status === 'running' ? '◐ ' : m.failCount > 0 ? '✗ ' : '✓ '}${m.server}${m.callCount > 1 ? ` ×${m.callCount}` : ''}`,
      );
    return formatDetailGroup('MCPs', shown, activeMcps.length, cap);
  }
  const shown = vm.activity.agents
    .slice(0, cap)
    .map((a) => `${a.status === 'running' ? '◐ ' : a.status === 'failed' ? '✗ ' : '✓ '}${a.name}`);
  return formatDetailGroup('Agents', shown, vm.activity.agents.length, cap, 'magenta');
}
