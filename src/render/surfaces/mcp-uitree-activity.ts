/* @host-contract
 * Activity & detail line UiTree builders for Codex CLI MCP Statusline (docs/host-contracts.md §1):
 * - Emits pure nested text nodes (no nested row containers) so baseline v1 multi-line `text`
 *   containers keep all rows inside one `PreparedText` stream with exact inter-span spacing.
 */
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import {
  type ActivitySummaryCategory,
  buildActivitySummaryCategories,
  formatToolFrequencyLabels,
} from '../lines/activity.ts';
import { buildCappedAgentJobRows } from '../lines/agent-progress.ts';
import { createUiTextNode, type UiTreeColor, type UiTreeNode } from './mcp-uitree-caps.ts';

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
  const row = cats.map((cat) => buildNamedCategoryNode(cat));
  return row.length > 0 ? [row] : [];
}

export function buildAgentJobUiRows(vm: SnapshotViewModel, maxRows: number, budgetCols: number): UiTreeNode[][] {
  return buildCappedAgentJobRows(vm.agentJobs, maxRows, budgetCols).map((row) => [
    {
      type: 'text',
      children: row.map(({ text, color }) =>
        createUiTextNode(text, { color: color === 'gray' ? 'status-metadata' : color }),
      ),
    },
  ]);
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
    const { entries } = formatToolFrequencyLabels(vm, cap);
    return formatDetailGroup('Tools', entries, vm.activity.toolFrequencies.length, cap);
  }
  if (lineId === 'skills') {
    const activeSkills = vm.activity.skills.filter((s) => s.invokedCount > 0);
    const shown = activeSkills.slice(0, cap).map((s) => `${s.name}${s.invokedCount > 1 ? ` ×${s.invokedCount}` : ''}`);
    return formatDetailGroup('Skills', shown, activeSkills.length, cap);
  }
  if (lineId === 'mcps') {
    const shown = vm.activity.mcps.slice(0, cap).map((m) => {
      const icon = m.status === 'running' ? '◐ ' : m.failCount > 0 ? '✗ ' : m.status === 'mounted' ? '○ ' : '✓ ';
      const countPart = m.callCount > 1 ? ` ×${m.callCount}` : '';
      const failPart = m.failCount > 0 ? ` (!${m.failCount})` : '';
      return `${icon}${m.server}${countPart}${failPart}`;
    });
    return formatDetailGroup('MCPs', shown, vm.activity.mcps.length, cap);
  }
  const shown = vm.activity.agents
    .slice(0, cap)
    .map((a) => `${a.status === 'running' ? '◐ ' : a.status === 'failed' ? '✗ ' : '✓ '}${a.name}`);
  return formatDetailGroup('Agents', shown, vm.activity.agents.length, cap, 'magenta');
}
