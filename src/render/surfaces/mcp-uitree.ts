/* @host-contract
 * Native Codex CLI MCP Statusline UiTree renderer (docs/host-contracts.md §1):
 * - Baseline 0.171-0.172 uses row/text/link/string; v2 col/badge primitives gate on cli_version >= 0.174.0.
 * - Delegates schema types and hard decode caps to mcp-uitree-caps.ts.
 */
import { isSemverAtLeast, MIN_MCP_V2_SEMVER } from '../../domain/guards.ts';
import type { ResolvedQuotaWindow } from '../../domain/quota.ts';
import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type ActivitySummaryCategory, buildActivitySummaryCategories } from '../lines/activity.ts';
import { formatQuotaResetSuffix } from '../lines/usage.ts';
import {
  createUiTextNode,
  enforceUiTreeCaps,
  type UiColNode,
  type UiRowNode,
  type UiTreeColor,
  type UiTreeNode,
} from './mcp-uitree-caps.ts';

export {
  createFallbackUiTree,
  enforceUiTreeCaps,
  measureUiTree,
  UITREE_MAX_DEPTH,
  UITREE_MAX_JSON_BYTES,
  UITREE_MAX_NODES,
  UITREE_MAX_TEXT_BYTES,
  type UiTreeNode,
} from './mcp-uitree-caps.ts';

function pctColorForUsed(pct: number): UiTreeColor {
  if (pct >= 80) return 'red';
  if (pct >= 50) return 'yellow';
  return 'cyan';
}

function pctColorForRemaining(pct: number): UiTreeColor {
  if (pct < 20) return 'red';
  if (pct < 50) return 'yellow';
  return 'green';
}

function buildIdentityChildren(vm: SnapshotViewModel): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('model')) {
    if (vm.model.name !== null) {
      const tags = [vm.model.effort, vm.model.serviceTier, vm.model.mode].filter((t): t is string => t !== null);
      const label = tags.length > 0 ? `${vm.model.name} (${tags.join(' · ')})` : vm.model.name;
      nodes.push(createUiTextNode(label, { color: 'cyan', weight: 'bold' }));
    } else {
      nodes.push(createUiTextNode(vm.runState, { color: 'status-metadata' }));
    }
  }

  if (segs.has('git') && vm.git !== null) {
    nodes.push(createUiTextNode(`git:${vm.git.summary}`, { color: vm.git.dirty ? 'yellow' : 'green' }));
  }

  return nodes;
}

function buildQuotaWindowNode(win: ResolvedQuotaWindow): UiTreeNode {
  const pct = Math.round(win.remainingPercent);
  const color = pctColorForRemaining(pct);
  const suffix = formatQuotaResetSuffix(win);
  if (suffix.length === 0) {
    return createUiTextNode(`${win.label} ${pct}%`, { color });
  }
  return {
    type: 'row',
    props: { gap: 1, wrap: 'nowrap' },
    children: [
      createUiTextNode(`${win.label} ${pct}%`, { color }),
      createUiTextNode(suffix, { color: 'status-metadata' }),
    ],
  };
}

function buildUsageChildren(vm: SnapshotViewModel): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('context') && vm.context.usedPercent !== null) {
    const pct = Math.round(vm.context.usedPercent);
    const tokPart =
      vm.context.usedTokens !== null && vm.context.effectiveWindow !== null
        ? ` (${formatCompactTokens(vm.context.usedTokens)}/${formatCompactTokens(vm.context.effectiveWindow)})`
        : '';
    nodes.push(createUiTextNode(`ctx ${pct}%${tokPart}`, { color: pctColorForUsed(pct) }));
  }

  if (segs.has('quota') && vm.quota !== null) {
    for (const win of vm.quota.windows) {
      nodes.push(buildQuotaWindowNode(win));
    }
  }

  if (segs.has('cost') && vm.cost !== null) {
    nodes.push(createUiTextNode(`cost ${vm.cost.formatted}`, { color: 'magenta' }));
  }
  return nodes;
}

function buildEnhancedUsageChildren(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('perf')) {
    const perfBits: string[] = [];
    if (vm.performance.cache.hitPercent !== null) {
      const tag = vm.performance.cache.isCumulativeFallback ? '~' : '';
      perfBits.push(`cache:${tag}${Math.round(vm.performance.cache.hitPercent)}%`);
    }
    if (vm.performance.lastTurnTtftMs !== null) {
      perfBits.push(`ttft:${formatDurationMs(vm.performance.lastTurnTtftMs)}`);
    }
    if (vm.performance.decodeTokensPerSec !== null) {
      perfBits.push(`tps:${vm.performance.decodeTokensPerSec.toFixed(1)}`);
    }
    if (perfBits.length > 0) {
      nodes.push(
        createUiTextNode(perfBits.join(' · '), {
          color: vm.performance.cache.anomalyDropPp !== null ? 'red' : 'status-metadata',
        }),
      );
    }
  }

  if (segs.has('badges')) {
    for (const badge of vm.badges) {
      if (useV2) {
        nodes.push({ type: 'badge', props: { color: badge.severity }, children: [badge.label] });
      } else {
        const color: UiTreeColor =
          badge.severity === 'danger' ? 'red' : badge.severity === 'warning' ? 'yellow' : 'status-metadata';
        nodes.push(createUiTextNode(`[${badge.label}]`, { color, weight: 'bold' }));
      }
    }
  }

  return nodes;
}

function activityHeaderColor(cat: ActivitySummaryCategory): UiTreeColor {
  if (cat.hasFailure) return 'yellow';
  if (cat.kind === 'skills' && cat.hasActive) return 'green';
  if (cat.kind === 'mcps' && cat.hasActive) return 'cyan';
  if (cat.kind === 'agents' && cat.hasRunning) return 'magenta';
  return 'status-metadata';
}

function buildActivityChildren(vm: SnapshotViewModel): UiTreeNode[] {
  return buildActivitySummaryCategories(vm).map((cat) => {
    const headerNode = createUiTextNode(cat.header, { color: activityHeaderColor(cat) });
    if (cat.detailList === null) return headerNode;
    return {
      type: 'row',
      props: { gap: 1, wrap: 'wrap' },
      children: [headerNode, createUiTextNode(cat.detailList, { color: 'status-metadata' })],
    };
  });
}

function formatDetailGroup(
  label: string,
  entries: readonly string[],
  totalCount: number,
  cap: number,
  color: UiTreeColor = 'status-metadata',
): UiTreeNode[] {
  if (entries.length === 0) return [];
  const more = totalCount > cap ? ` +${totalCount - cap}` : '';
  return [createUiTextNode(`${label}: ${entries.join(', ')}${more}`, { color })];
}

function buildDetailLineChildren(vm: SnapshotViewModel, lineId: 'tools' | 'skills' | 'mcps' | 'agents'): UiTreeNode[] {
  const cap = Math.max(1, vm.config.maxItemsPerLine);
  if (lineId === 'tools') {
    const shown = vm.activity.tools.slice(0, cap).map((t) => {
      const prefix = t.status === 'running' ? '*' : t.status === 'failed' ? '!' : '';
      return `${prefix}${t.name}${t.count > 1 ? ` x${t.count}` : ''}`;
    });
    return formatDetailGroup('tools', shown, vm.activity.tools.length, cap);
  }
  if (lineId === 'skills') {
    const shown = vm.activity.skills
      .slice(0, cap)
      .map((s) => `${s.name}${s.invokedCount > 1 ? ` x${s.invokedCount}` : ''}`);
    return formatDetailGroup('skills', shown, vm.activity.skills.length, cap);
  }
  if (lineId === 'mcps') {
    const shown = vm.activity.mcps
      .slice(0, cap)
      .map(
        (m) =>
          `${m.status === 'running' ? '*' : m.failCount > 0 ? '!' : ''}${m.server}${m.callCount > 1 ? ` x${m.callCount}` : ''}`,
      );
    return formatDetailGroup('mcps', shown, vm.activity.mcps.length, cap);
  }
  const shown = vm.activity.agents.slice(0, cap).map((a) => `${a.status === 'running' ? '*' : ''}${a.name}`);
  return formatDetailGroup('agents', shown, vm.activity.agents.length, cap, 'magenta');
}

function interleaveSeparators(nodes: readonly UiTreeNode[]): UiTreeNode[] {
  const out: UiTreeNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (i > 0) out.push(createUiTextNode('│', { color: 'status-metadata' }));
    const item = nodes[i];
    if (item !== undefined) out.push(item);
  }
  return out;
}

export function renderMcpUiTree(vm: SnapshotViewModel): UiTreeNode | null {
  const useV2 = isSemverAtLeast(vm.cliVersion, MIN_MCP_V2_SEMVER[0], MIN_MCP_V2_SEMVER[1], MIN_MCP_V2_SEMVER[2]);
  const hasActivitySummary = vm.enabledLines.includes('activity');
  const rows: UiTreeNode[][] = [];

  for (const lineId of vm.enabledLines) {
    if (lineId === 'identity') {
      const items = buildIdentityChildren(vm);
      if (items.length > 0) rows.push(items);
    } else if (lineId === 'usage') {
      const items = buildUsageChildren(vm);
      if (items.length > 0) rows.push(items);
      const enhanced = buildEnhancedUsageChildren(vm, useV2);
      if (enhanced.length > 0) rows.push(enhanced);
    } else if (lineId === 'activity') {
      const items = buildActivityChildren(vm);
      if (items.length > 0) rows.push(items);
    } else if (!hasActivitySummary) {
      const items = buildDetailLineChildren(vm, lineId);
      if (items.length > 0) rows.push(items);
    }
  }

  if (rows.length === 0) return null;

  if (useV2 && rows.length > 1) {
    const col: UiColNode = {
      type: 'col',
      props: { gap: 0 },
      children: rows.map((items) => ({
        type: 'row',
        props: { gap: 1, wrap: 'wrap' },
        children: interleaveSeparators(items),
      })),
    };
    return enforceUiTreeCaps(col);
  }

  const flat = rows.flat();
  const root: UiRowNode = {
    type: 'row',
    props: { gap: 1, wrap: 'wrap' },
    children: interleaveSeparators(flat),
  };
  return enforceUiTreeCaps(root);
}

function extractUiNodeText(node: UiTreeNode | null): string {
  if (node === null) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'badge') return node.children[0];
  if (node.type === 'text' || node.type === 'link') {
    return node.children.map((child) => extractUiNodeText(child)).join('');
  }
  if (node.type === 'col') {
    return node.children.map((child) => extractUiNodeText(child)).join('\n');
  }
  const sep = ' '.repeat(Math.max(0, node.props.gap));
  return node.children.map((child) => extractUiNodeText(child)).join(sep);
}

export function renderPlainStatuslineSummary(vm: SnapshotViewModel): string {
  const hasActivitySummary = vm.enabledLines.includes('activity');
  const lines: string[] = [];

  for (const lineId of vm.enabledLines) {
    if (lineId === 'identity') {
      const items = buildIdentityChildren(vm).map((n) => extractUiNodeText(n));
      if (items.length > 0) lines.push(items.join(' │ '));
    } else if (lineId === 'usage') {
      const usageItems = buildUsageChildren(vm).map((n) => extractUiNodeText(n));
      if (usageItems.length > 0) lines.push(usageItems.join(' │ '));
      const enhancedItems = buildEnhancedUsageChildren(vm, false).map((n) => extractUiNodeText(n));
      if (enhancedItems.length > 0) lines.push(enhancedItems.join(' │ '));
    } else if (lineId === 'activity') {
      for (const cat of buildActivitySummaryCategories(vm)) {
        lines.push(cat.detailList !== null ? `${cat.header} ${cat.detailList}` : cat.header);
      }
    } else if (!hasActivitySummary) {
      const items = buildDetailLineChildren(vm, lineId).map((n) => extractUiNodeText(n));
      if (items.length > 0) lines.push(items.join(' │ '));
    }
  }

  return lines.join('\n');
}
