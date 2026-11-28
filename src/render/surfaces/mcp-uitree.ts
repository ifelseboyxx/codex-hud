/* @host-contract
 * Native Codex CLI MCP Statusline UiTree renderer (docs/host-contracts.md §1):
 * - Baseline 0.171-0.172 uses only row/text/link; v2 col/badge primitives gate on cli_version >= 0.174.0.
 * - Hard decode caps enforced before serialization: <= 64 KiB JSON, <= 256 non-null nodes, depth <= 16,
 *   <= 16 KiB UTF-8 leaf text, link.href strictly http(s) <= 8 KiB (never file:/// in UiTree).
 */
import { isSemverAtLeast, MIN_MCP_V2_SEMVER } from '../../domain/guards.ts';
import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import { hasC0C1ControlChars } from '../../domain/text.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { formatActivitySummaryTokens } from '../lines/activity.ts';
import { formatQuotaWindowPlain } from '../lines/usage.ts';

export const UITREE_MAX_JSON_BYTES: number = 64 * 1024;
export const UITREE_MAX_NODES: number = 256;
export const UITREE_MAX_DEPTH: number = 16;
const UITREE_MAX_LEAF_BYTES = 16 * 1024;
const UITREE_MAX_LINK_BYTES = 8 * 1024;

export type UiTreeColor = 'cyan' | 'green' | 'yellow' | 'red' | 'magenta' | 'dim' | 'white';
export type UiTreeBadgeTone = 'secondary' | 'info' | 'success' | 'warning' | 'danger';

export interface UiTextNode {
  readonly type: 'text';
  readonly text: string;
  readonly color?: UiTreeColor;
  readonly weight?: 'bold' | 'normal';
}

export interface UiLinkNode {
  readonly type: 'link';
  readonly text: string;
  readonly href: string;
}

export interface UiBadgeNode {
  readonly type: 'badge';
  readonly text: string;
  readonly tone?: UiTreeBadgeTone;
}

export interface UiRowNode {
  readonly type: 'row';
  readonly gap?: number;
  readonly wrap?: 'nowrap' | 'wrap';
  readonly children: readonly UiTreeNode[];
}

export interface UiColNode {
  readonly type: 'col';
  readonly gap?: number;
  readonly children: readonly UiTreeNode[];
}

export type UiTreeNode = UiTextNode | UiLinkNode | UiBadgeNode | UiRowNode | UiColNode;

export interface UiTreeStats {
  readonly nodes: number;
  readonly maxDepth: number;
  readonly jsonBytes: number;
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  let out = '';
  let bytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function isSafeHttpHref(href: string): boolean {
  if (hasC0C1ControlChars(href) || /[\s\u202a-\u202e\u2066-\u2069]/.test(href)) return false;
  if (Buffer.byteLength(href, 'utf8') > UITREE_MAX_LINK_BYTES) return false;
  try {
    const parsed = new URL(href);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function sanitizeNode(node: UiTreeNode, depth: number, budget: { remaining: number }): UiTreeNode | null {
  if (depth > UITREE_MAX_DEPTH || budget.remaining <= 0) return null;
  budget.remaining -= 1;

  if (node.type === 'text') {
    const text = truncateUtf8Bytes(node.text, UITREE_MAX_LEAF_BYTES);
    return { ...node, text };
  }
  if (node.type === 'badge') {
    const text = truncateUtf8Bytes(node.text, UITREE_MAX_LEAF_BYTES);
    return { ...node, text };
  }
  if (node.type === 'link') {
    const text = truncateUtf8Bytes(node.text, UITREE_MAX_LEAF_BYTES);
    if (!isSafeHttpHref(node.href)) {
      return { type: 'text', text };
    }
    return { type: 'link', text, href: node.href };
  }
  const nextChildren: UiTreeNode[] = [];
  for (const child of node.children) {
    if (budget.remaining <= 0) break;
    const cleaned = sanitizeNode(child, depth + 1, budget);
    if (cleaned !== null) nextChildren.push(cleaned);
  }
  if (nextChildren.length === 0) return null;
  return node.type === 'row'
    ? { type: 'row', gap: node.gap, wrap: node.wrap, children: nextChildren }
    : { type: 'col', gap: node.gap, children: nextChildren };
}

export function measureUiTree(node: UiTreeNode | null): UiTreeStats {
  if (node === null) return { nodes: 0, maxDepth: 0, jsonBytes: 4 };
  let nodes = 0;
  let maxDepth = 0;
  const walk = (cur: UiTreeNode, depth: number): void => {
    nodes += 1;
    if (depth > maxDepth) maxDepth = depth;
    if (cur.type === 'row' || cur.type === 'col') {
      for (const child of cur.children) walk(child, depth + 1);
    }
  };
  walk(node, 1);
  return { nodes, maxDepth, jsonBytes: Buffer.byteLength(JSON.stringify(node), 'utf8') };
}

export function enforceUiTreeCaps(node: UiTreeNode | null): UiTreeNode | null {
  if (node === null) return null;
  const capped = sanitizeNode(node, 1, { remaining: UITREE_MAX_NODES });
  if (capped === null) return null;
  if (Buffer.byteLength(JSON.stringify(capped), 'utf8') <= UITREE_MAX_JSON_BYTES) return capped;
  return { type: 'text', text: 'codex-hud', color: 'dim' };
}

export function createFallbackUiTree(label: string = 'codex-hud'): UiTreeNode {
  return { type: 'text', text: truncateUtf8Bytes(label, 128), color: 'dim' };
}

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

function buildIdentityChildren(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('model')) {
    if (vm.model.name !== null) {
      const tags = [vm.model.effort, vm.model.serviceTier, vm.model.mode].filter((t): t is string => t !== null);
      const label = tags.length > 0 ? `${vm.model.name} (${tags.join(' · ')})` : vm.model.name;
      nodes.push({ type: 'text', text: label, color: 'cyan', weight: 'bold' });
    } else {
      nodes.push({ type: 'text', text: vm.runState, color: 'dim' });
    }
  }

  if (segs.has('git') && vm.git !== null) {
    nodes.push({
      type: 'text',
      text: `git:${vm.git.summary}`,
      color: vm.git.dirty ? 'yellow' : 'green',
    });
  }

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
      nodes.push({
        type: 'text',
        text: perfBits.join(' · '),
        color: vm.performance.cache.anomalyDropPp !== null ? 'red' : 'dim',
      });
    }
  }

  if (segs.has('badges')) {
    for (const badge of vm.badges) {
      if (useV2) {
        nodes.push({ type: 'badge', text: badge.label, tone: badge.severity });
      } else {
        const color: UiTreeColor =
          badge.severity === 'danger' ? 'red' : badge.severity === 'warning' ? 'yellow' : 'dim';
        nodes.push({ type: 'text', text: `[${badge.label}]`, color, weight: 'bold' });
      }
    }
  }
  return nodes;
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
    nodes.push({ type: 'text', text: `ctx ${pct}%${tokPart}`, color: pctColorForUsed(pct) });
  }

  if (segs.has('quota') && vm.quota !== null) {
    for (const win of vm.quota.windows) {
      nodes.push({
        type: 'text',
        text: formatQuotaWindowPlain(win),
        color: pctColorForRemaining(Math.round(win.remainingPercent)),
      });
    }
  }

  if (segs.has('cost') && vm.cost !== null) {
    nodes.push({ type: 'text', text: `cost ${vm.cost.formatted}`, color: 'magenta' });
  }
  return nodes;
}

function buildActivityChildren(vm: SnapshotViewModel): UiTreeNode[] {
  const parts = formatActivitySummaryTokens(vm);
  if (parts.length === 0) return [];
  const hasFail = vm.activity.summary.toolsFailed > 0 || vm.activity.summary.mcpsFailed > 0;
  return [{ type: 'text', text: parts.join(' · '), color: hasFail ? 'yellow' : 'dim' }];
}

function buildDetailLineChildren(vm: SnapshotViewModel, lineId: 'tools' | 'skills' | 'mcps' | 'agents'): UiTreeNode[] {
  const cap = Math.max(1, vm.config.maxItemsPerLine);
  if (lineId === 'tools' && vm.activity.tools.length > 0) {
    const shown = vm.activity.tools.slice(0, cap).map((t) => {
      const prefix = t.status === 'running' ? '*' : t.status === 'failed' ? '!' : '';
      const cnt = t.count > 1 ? ` x${t.count}` : '';
      return `${prefix}${t.name}${cnt}`;
    });
    const more = vm.activity.tools.length > cap ? ` +${vm.activity.tools.length - cap}` : '';
    return [{ type: 'text', text: `tools: ${shown.join(', ')}${more}`, color: 'dim' }];
  }
  if (lineId === 'skills' && vm.activity.skills.length > 0) {
    const shown = vm.activity.skills
      .slice(0, cap)
      .map((s) => `${s.name}${s.invokedCount > 1 ? ` x${s.invokedCount}` : ''}`);
    const more = vm.activity.skills.length > cap ? ` +${vm.activity.skills.length - cap}` : '';
    return [{ type: 'text', text: `skills: ${shown.join(', ')}${more}`, color: 'dim' }];
  }
  if (lineId === 'mcps' && vm.activity.mcps.length > 0) {
    const shown = vm.activity.mcps.slice(0, cap).map((m) => {
      const prefix = m.status === 'running' ? '*' : m.failCount > 0 ? '!' : '';
      return `${prefix}${m.server}`;
    });
    const more = vm.activity.mcps.length > cap ? ` +${vm.activity.mcps.length - cap}` : '';
    return [{ type: 'text', text: `mcps: ${shown.join(', ')}${more}`, color: 'dim' }];
  }
  if (lineId === 'agents' && vm.activity.agents.length > 0) {
    const shown = vm.activity.agents.slice(0, cap).map((a) => `${a.status === 'running' ? '*' : ''}${a.name}`);
    const more = vm.activity.agents.length > cap ? ` +${vm.activity.agents.length - cap}` : '';
    return [{ type: 'text', text: `agents: ${shown.join(', ')}${more}`, color: 'magenta' }];
  }
  return [];
}

function interleaveSeparators(nodes: readonly UiTreeNode[]): UiTreeNode[] {
  const out: UiTreeNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (i > 0) out.push({ type: 'text', text: '│', color: 'dim' });
    const item = nodes[i];
    if (item) out.push(item);
  }
  return out;
}

export function renderMcpUiTree(vm: SnapshotViewModel): UiTreeNode | null {
  const useV2 = isSemverAtLeast(vm.cliVersion, MIN_MCP_V2_SEMVER[0], MIN_MCP_V2_SEMVER[1], MIN_MCP_V2_SEMVER[2]);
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
      const items = buildActivityChildren(vm);
      if (items.length > 0) rows.push(items);
    } else if (!hasActivitySummary || useV2) {
      const items = buildDetailLineChildren(vm, lineId);
      if (items.length > 0) rows.push(items);
    }
  }

  if (rows.length === 0) return null;

  if (useV2 && rows.length > 1) {
    const col: UiColNode = {
      type: 'col',
      gap: 0,
      children: rows.map((items) => ({
        type: 'row',
        gap: 1,
        wrap: 'wrap',
        children: interleaveSeparators(items),
      })),
    };
    return enforceUiTreeCaps(col);
  }

  const flat = rows.flat();
  const root: UiRowNode = {
    type: 'row',
    gap: 1,
    wrap: 'wrap',
    children: interleaveSeparators(flat),
  };
  return enforceUiTreeCaps(root);
}
