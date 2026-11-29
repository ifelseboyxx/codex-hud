/* @host-contract
 * Native Codex CLI MCP Statusline UiTree renderer (docs/host-contracts.md §1):
 * - Baseline 0.171-0.172 uses row/text/link/string; v2 col/badge primitives gate on cli_version >= 0.174.0.
 * - Delegates schema types and hard decode caps to mcp-uitree-caps.ts.
 */
import { isSemverAtLeast, MIN_MCP_V2_SEMVER } from '../../domain/guards.ts';
import type { ResolvedQuotaWindow } from '../../domain/quota.ts';
import { formatCompactTokens, formatSessionElapsed, formatTpsText, formatTtftMs } from '../../domain/telemetry.ts';
import type { ResolvedGitInfo, SnapshotViewModel } from '../../domain/view-model.ts';
import {
  type ActivitySummaryCategory,
  type ActivityToolBadge,
  buildActivitySummaryCategories,
  shouldShowToolFailCount,
} from '../lines/activity.ts';
import {
  BAD_TTFT_MS,
  FAST_TPS_THRESHOLD,
  GOOD_CACHE_PCT,
  GOOD_TTFT_MS,
  resolveEffortTierGlyph,
  SLOW_TPS_THRESHOLD,
  WARN_TTFT_MS,
} from '../lines/identity.ts';
import { describeQuotaWindow, formatContextPctText } from '../lines/usage.ts';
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

const CONTEXT_BAR_WIDTH = 10;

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

function effortUiColor(effort: string): UiTreeColor {
  const low = effort.toLowerCase();
  if (low === 'max' || low === 'high') return 'yellow';
  if (low === 'xhigh') return 'white';
  if (low === 'medium') return 'cyan';
  return 'status-metadata';
}

function buildModelNode(vm: SnapshotViewModel): UiTreeNode {
  const { name, effort, serviceTier, mode } = vm.model;
  if (name === null) {
    return createUiTextNode(vm.runState, { color: 'status-metadata' });
  }
  const extraTags = [serviceTier, mode].filter((t): t is string => t !== null);
  const children: UiTreeNode[] = [
    createUiTextNode('[', { color: 'status-metadata' }),
    createUiTextNode(name, { color: 'cyan', weight: 'bold' }),
  ];
  if (effort !== null) {
    const glyph = resolveEffortTierGlyph(effort);
    children.push(createUiTextNode(` ${glyph} ${effort}`, { color: effortUiColor(effort) }));
  }
  if (extraTags.length > 0) {
    children.push(createUiTextNode(` · ${extraTags.join(' · ')}]`, { color: 'status-metadata' }));
  } else {
    children.push(createUiTextNode(']', { color: 'status-metadata' }));
  }
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function appendGitFlagNodes(git: ResolvedGitInfo, children: UiTreeNode[]): void {
  if (git.conflicted > 0) children.push(createUiTextNode('=', { color: 'red' }));
  if (git.staged > 0) children.push(createUiTextNode('+', { color: 'green' }));
  if (git.unstaged > 0) children.push(createUiTextNode('!', { color: 'yellow' }));
  if (git.deleted > 0) children.push(createUiTextNode('-', { color: 'red' }));
  if (git.renamed > 0) children.push(createUiTextNode('>', { color: 'cyan' }));
  if (git.untracked > 0) children.push(createUiTextNode('?', { color: 'status-metadata' }));
  if (git.stash > 0) children.push(createUiTextNode('$', { color: 'magenta' }));
}

function buildLocationNode(vm: SnapshotViewModel): UiTreeNode | null {
  const children: UiTreeNode[] = [];
  if (vm.cwdBasename !== null && vm.cwdBasename.length > 0) {
    children.push(createUiTextNode(vm.cwdBasename, { color: 'blue', weight: 'bold' }));
  }
  if (vm.git !== null) {
    const prefix = vm.git.detached ? `@${vm.git.branch}` : vm.git.branch;
    const hasDetails = vm.git.flags.length > 0 || vm.git.aheadBehind.length > 0;
    children.push(createUiTextNode(children.length > 0 ? ' git:(' : 'git:(', { color: 'cyan' }));
    children.push(createUiTextNode(hasDetails ? `${prefix} ` : prefix, { color: 'green' }));
    if (hasDetails) {
      appendGitFlagNodes(vm.git, children);
      const abLead = vm.git.flags.length > 0 ? ' ' : '';
      if (vm.git.ahead > 0) {
        children.push(createUiTextNode(`${abLead}↑${vm.git.ahead}`, { color: 'cyan' }));
        if (vm.git.behind > 0) children.push(createUiTextNode(`↓${vm.git.behind}`, { color: 'magenta' }));
      } else if (vm.git.behind > 0) {
        children.push(createUiTextNode(`${abLead}↓${vm.git.behind}`, { color: 'magenta' }));
      }
    } else if (vm.git.dirty) {
      children.push(createUiTextNode('*', { color: 'yellow' }));
    }
    children.push(createUiTextNode(')', { color: 'cyan' }));
  }
  if (children.length === 0) return null;
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function buildPerfNode(vm: SnapshotViewModel): UiTreeNode | null {
  const { cache, lastTurnTtftMs, decodeTokensPerSec } = vm.performance;
  const children: UiTreeNode[] = [];

  if (decodeTokensPerSec !== null) {
    const color: UiTreeColor =
      decodeTokensPerSec >= FAST_TPS_THRESHOLD ? 'green' : decodeTokensPerSec < SLOW_TPS_THRESHOLD ? 'yellow' : 'cyan';
    children.push(createUiTextNode(formatTpsText(decodeTokensPerSec), { color }));
  }

  if (lastTurnTtftMs !== null) {
    const color: UiTreeColor =
      lastTurnTtftMs <= GOOD_TTFT_MS
        ? 'green'
        : lastTurnTtftMs <= WARN_TTFT_MS
          ? 'white'
          : lastTurnTtftMs <= BAD_TTFT_MS
            ? 'yellow'
            : 'red';
    children.push(createUiTextNode(children.length > 0 ? ' · TTFT ' : 'TTFT ', { color: 'status-metadata' }));
    children.push(createUiTextNode(formatTtftMs(lastTurnTtftMs), { color }));
  }

  if (cache.hitPercent !== null) {
    const clamped = Math.max(0, Math.min(100, cache.hitPercent));
    const pctText = clamped >= 99.95 ? '100%' : `${Math.round(clamped)}%`;
    const isAnomaly = cache.anomalyDropPp !== null;
    const color: UiTreeColor = isAnomaly ? 'red' : clamped >= GOOD_CACHE_PCT ? 'green' : 'yellow';
    const tag = cache.isCumulativeFallback ? '~' : '';
    const bang = isAnomaly ? '!' : '';
    children.push(createUiTextNode(children.length > 0 ? ' · Cache ' : 'Cache ', { color: 'status-metadata' }));
    children.push(createUiTextNode(`${tag}${pctText}${bang}`, { color }));
  }

  if (children.length === 0) return null;
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function buildIdentityChildren(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('model')) {
    nodes.push(buildModelNode(vm));
  }

  if (segs.has('git')) {
    const loc = buildLocationNode(vm);
    if (loc !== null) nodes.push(loc);
  }

  if (segs.has('duration') && vm.elapsedSeconds !== null) {
    const dur = formatSessionElapsed(vm.elapsedSeconds);
    if (dur.length > 0) {
      nodes.push({
        type: 'row',
        props: { gap: 0, wrap: 'nowrap' },
        children: [createUiTextNode('◷ ', { color: 'status-metadata' }), createUiTextNode(dur, { color: 'white' })],
      });
    }
  }

  if (segs.has('perf')) {
    const perfNode = buildPerfNode(vm);
    if (perfNode !== null) nodes.push(perfNode);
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

function buildContextNode(vm: SnapshotViewModel): UiTreeNode | null {
  const { usedTokens, effectiveWindow, usedPercent } = vm.context;
  if (usedPercent === null) return null;
  const clamped = Math.max(0, Math.min(100, usedPercent));
  let filled = Math.round((clamped / 100) * CONTEXT_BAR_WIDTH);
  if (clamped > 0 && filled === 0) filled = 1;
  const empty = Math.max(0, CONTEXT_BAR_WIDTH - filled);
  const color = pctColorForUsed(clamped);
  const pctText = formatContextPctText(clamped);

  const children: UiTreeNode[] = [createUiTextNode('Context ', { color: 'status-metadata' })];
  if (filled > 0) children.push(createUiTextNode('█'.repeat(filled), { color }));
  if (empty > 0) children.push(createUiTextNode('░'.repeat(empty), { color: 'status-metadata' }));
  children.push(createUiTextNode(` ${pctText}`, { color, weight: 'bold' }));
  if (usedTokens !== null && effectiveWindow !== null) {
    children.push(
      createUiTextNode(` (${formatCompactTokens(usedTokens)}/${formatCompactTokens(effectiveWindow)})`, {
        color: 'status-metadata',
      }),
    );
  }
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function appendQuotaWindowNodes(win: ResolvedQuotaWindow, trailingSep: string, children: UiTreeNode[]): void {
  const d = describeQuotaWindow(win);
  const valColor = pctColorForRemaining(d.remainingPct);
  children.push(`${d.label}: `);
  children.push(createUiTextNode(d.pctText, { color: valColor }));
  if (d.resetText === null) {
    const tail = `${d.showLeft ? ' left' : ''}${trailingSep}`;
    if (tail.length > 0) children.push(createUiTextNode(tail, { color: 'status-metadata' }));
    return;
  }
  const leftPrefix = d.showLeft ? ' left ' : ' ';
  if (d.etaText !== null) {
    children.push(createUiTextNode(`${leftPrefix}(${d.resetText} · `, { color: 'status-metadata' }));
    children.push(createUiTextNode(d.etaText, { color: d.etaUrgent ? 'red' : 'yellow' }));
    children.push(createUiTextNode(`)${trailingSep}`, { color: 'status-metadata' }));
  } else {
    children.push(createUiTextNode(`${leftPrefix}(${d.resetText})${trailingSep}`, { color: 'status-metadata' }));
  }
}

function buildQuotaGroupNode(windows: readonly ResolvedQuotaWindow[]): UiTreeNode | null {
  if (windows.length === 0) return null;
  const children: UiTreeNode[] = [];
  for (let i = 0; i < windows.length; i += 1) {
    const win = windows[i];
    if (!win) continue;
    const trailingSep = i < windows.length - 1 ? ' | ' : '';
    appendQuotaWindowNodes(win, trailingSep, children);
  }
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function buildUsageChildren(vm: SnapshotViewModel): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('context')) {
    const ctxNode = buildContextNode(vm);
    if (ctxNode !== null) nodes.push(ctxNode);
  }

  if (segs.has('quota') && vm.quota !== null) {
    const qNode = buildQuotaGroupNode(vm.quota.windows);
    if (qNode !== null) nodes.push(qNode);
  }

  if (segs.has('cost') && vm.cost !== null) {
    nodes.push({
      type: 'row',
      props: { gap: 0, wrap: 'nowrap' },
      children: [
        createUiTextNode('cost ', { color: 'status-metadata' }),
        createUiTextNode(vm.cost.formatted, { color: 'magenta' }),
      ],
    });
  }
  return nodes;
}

function buildToolBadgeNode(item: ActivityToolBadge, trailingSep: string): UiTreeNode {
  const icon = item.status === 'running' ? '◐' : item.status === 'failed' ? '✗' : '✓';
  const iconColor: UiTreeColor = item.status === 'running' ? 'yellow' : item.status === 'failed' ? 'red' : 'green';
  const nameNode: UiTreeNode =
    item.status === 'completed'
      ? item.name
      : createUiTextNode(item.name, { color: item.status === 'running' ? 'cyan' : 'red' });
  const showFail = shouldShowToolFailCount(item);
  const children: UiTreeNode[] = [
    createUiTextNode(`${icon} `, { color: iconColor }),
    nameNode,
    createUiTextNode(showFail ? ` ×${item.count}` : ` ×${item.count}${trailingSep}`, { color: 'status-metadata' }),
  ];
  if (showFail) {
    children.push(createUiTextNode(` (!${item.failedCount})`, { color: 'red' }));
    if (trailingSep.length > 0) children.push(createUiTextNode(trailingSep, { color: 'status-metadata' }));
  }
  return { type: 'row', props: { gap: 0, wrap: 'nowrap' }, children };
}

function buildToolsCategoryNode(cat: ActivitySummaryCategory): UiTreeNode | null {
  if (cat.toolBadges.length === 0) return null;
  const children: UiTreeNode[] = [];
  for (let i = 0; i < cat.toolBadges.length; i += 1) {
    const badge = cat.toolBadges[i];
    if (!badge) continue;
    const isLast = i === cat.toolBadges.length - 1;
    const trailingSep = !isLast ? ' | ' : cat.overflowCount > 0 ? ` | (+${cat.overflowCount})` : '';
    children.push(buildToolBadgeNode(badge, trailingSep));
  }
  return { type: 'row', props: { gap: 0, wrap: 'wrap' }, children };
}

function buildNamedCategoryNode(cat: ActivitySummaryCategory): UiTreeNode {
  const leadColor: UiTreeColor = cat.hasFailure
    ? 'red'
    : cat.hasRunning
      ? 'yellow'
      : cat.kind === 'agents'
        ? 'magenta'
        : cat.hasActive
          ? 'green'
          : 'status-metadata';
  if (cat.detailList === null) {
    return createUiTextNode(cat.header, { color: leadColor });
  }
  const detailColor: UiTreeColor = cat.kind === 'agents' ? 'magenta' : 'cyan';
  return {
    type: 'row',
    props: { gap: 0, wrap: 'wrap' },
    children: [
      createUiTextNode(`${cat.header}: `, { color: leadColor }),
      createUiTextNode(cat.detailList, { color: detailColor }),
    ],
  };
}

function buildActivityRows(vm: SnapshotViewModel): UiTreeNode[][] {
  const cats = buildActivitySummaryCategories(vm);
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

function buildDetailLineChildren(vm: SnapshotViewModel, lineId: 'tools' | 'skills' | 'mcps' | 'agents'): UiTreeNode[] {
  const cap = Math.max(1, vm.config.maxItemsPerLine);
  if (lineId === 'tools') {
    const shown = vm.activity.tools.slice(0, cap).map((t) => {
      const icon = t.status === 'running' ? '◐ ' : t.status === 'failed' ? '✗ ' : '✓ ';
      return `${icon}${t.name}${t.count > 1 ? ` ×${t.count}` : ''}`;
    });
    return formatDetailGroup('Tools', shown, vm.activity.tools.length, cap);
  }
  if (lineId === 'skills') {
    const shown = vm.activity.skills
      .slice(0, cap)
      .map((s) => `${s.name}${s.invokedCount > 1 ? ` ×${s.invokedCount}` : ''}`);
    return formatDetailGroup('Skills', shown, vm.activity.skills.length, cap);
  }
  if (lineId === 'mcps') {
    const shown = vm.activity.mcps
      .slice(0, cap)
      .map(
        (m) =>
          `${m.status === 'running' ? '◐ ' : m.failCount > 0 ? '✗ ' : m.callCount > 0 ? '✓ ' : ''}${m.server}${m.callCount > 1 ? ` ×${m.callCount}` : ''}`,
      );
    return formatDetailGroup('MCPs', shown, vm.activity.mcps.length, cap);
  }
  const shown = vm.activity.agents
    .slice(0, cap)
    .map((a) => `${a.status === 'running' ? '◐ ' : a.status === 'failed' ? '✗ ' : '✓ '}${a.name}`);
  return formatDetailGroup('Agents', shown, vm.activity.agents.length, cap, 'magenta');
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

function collectLayoutRows(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[][] {
  const hasActivitySummary = vm.enabledLines.includes('activity');
  const rows: UiTreeNode[][] = [];
  for (const lineId of vm.enabledLines) {
    if (lineId === 'identity') {
      const items = buildIdentityChildren(vm, useV2);
      if (items.length > 0) rows.push(items);
    } else if (lineId === 'usage') {
      const items = buildUsageChildren(vm);
      if (items.length > 0) rows.push(items);
    } else if (lineId === 'activity') {
      rows.push(...buildActivityRows(vm));
    } else if (!hasActivitySummary) {
      const items = buildDetailLineChildren(vm, lineId);
      if (items.length > 0) rows.push(items);
    }
  }
  return rows;
}

export function renderMcpUiTree(vm: SnapshotViewModel): UiTreeNode | null {
  const useV2 = isSemverAtLeast(vm.cliVersion, MIN_MCP_V2_SEMVER[0], MIN_MCP_V2_SEMVER[1], MIN_MCP_V2_SEMVER[2]);
  const rows = collectLayoutRows(vm, useV2);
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

  const root: UiRowNode = {
    type: 'row',
    props: { gap: 1, wrap: 'wrap' },
    children: interleaveSeparators(rows.flat()),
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
  return collectLayoutRows(vm, false)
    .map((items) => items.map((n) => extractUiNodeText(n)).join(' │ '))
    .filter((line) => line.length > 0)
    .join('\n');
}
