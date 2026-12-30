/* @host-contract
 * Native Codex CLI MCP Statusline UiTree renderer (docs/host-contracts.md §1):
 * - Baseline 0.171-0.173 emits multi-line `text` with '\n' hard breaks (no nested `row`/`col`/`badge`);
 *   v2 `col`/`badge` primitives gate on cli_version >= 0.174.0. Both stay within Codex's 4-row cap.
 * - Delegates schema types/decode caps to mcp-uitree-caps.ts and activity builders to mcp-uitree-activity.ts.
 */
import { isSemverAtLeast, MIN_MCP_V2_SEMVER } from '../../domain/guards.ts';
import type { ResolvedQuotaWindow } from '../../domain/quota.ts';
import type { HudSeverity } from '../../domain/schema.ts';
import { formatSessionElapsed, formatTpsText, formatTtftMs } from '../../domain/telemetry.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { MAX_PLAIN_SUMMARY_INLINE_ITEMS } from '../lines/activity.ts';
import {
  BAD_TTFT_MS,
  FAST_TPS_THRESHOLD,
  formatGitDiffParts,
  GOOD_CACHE_PCT,
  GOOD_TTFT_MS,
  resolveEffortTierGlyph,
  SLOW_TPS_THRESHOLD,
  WARN_TTFT_MS,
} from '../lines/identity.ts';
import { describeContextDisplay, describeQuotaWindow } from '../lines/usage.ts';
import { resolveLineBudget } from '../pack-line.ts';
import { buildActivityRows, buildAgentJobUiRows, buildDetailLineChildren } from './mcp-uitree-activity.ts';
import {
  createUiTextNode,
  enforceUiTreeCaps,
  type UiColNode,
  type UiRowNode,
  type UiTextNode,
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

const MAX_UITREE_STATUSLINE_ROWS = 4;
// codex-cli 0.180 draws 3 provider rows at any terminal height and drops the rest without a hint.
const SAFE_JOB_LAYOUT_ROWS = 3;
// The host never reports the terminal width, and it cuts the right end, where a job says how long it has been silent.
const SAFE_JOB_ROW_COLS = 100;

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
  return { type: 'text', children };
}

function buildLocationNode(vm: SnapshotViewModel): UiTreeNode | null {
  const children: UiTreeNode[] = [];
  if (vm.cwdBasename !== null && vm.cwdBasename.length > 0) {
    children.push(createUiTextNode(vm.cwdBasename, { color: 'blue', weight: 'bold' }));
  }
  if (vm.git !== null) {
    const prefix = vm.git.detached ? `@${vm.git.branch}` : vm.git.branch;
    const hasConflict = vm.git.conflicted > 0;
    const showAb = !vm.config.isNarrow && vm.git.aheadBehind.length > 0;
    const hasInner = hasConflict || showAb;
    children.push(createUiTextNode(children.length > 0 ? ' git:(' : 'git:(', { color: 'cyan' }));
    children.push(createUiTextNode(hasInner ? `${prefix} ` : prefix, { color: 'green' }));
    if (hasConflict) {
      children.push(createUiTextNode(`=${vm.git.conflicted}`, { color: 'red' }));
    }
    if (showAb) {
      const abLead = hasConflict ? ' ' : '';
      if (vm.git.ahead > 0) {
        children.push(createUiTextNode(`${abLead}↑${vm.git.ahead}`, { color: 'cyan' }));
        if (vm.git.behind > 0) children.push(createUiTextNode(`↓${vm.git.behind}`, { color: 'magenta' }));
      } else if (vm.git.behind > 0) {
        children.push(createUiTextNode(`${abLead}↓${vm.git.behind}`, { color: 'magenta' }));
      }
    } else if (!hasConflict && vm.git.changedFiles === 0 && vm.git.dirty) {
      children.push(createUiTextNode('*', { color: 'yellow' }));
    }
    children.push(createUiTextNode(')', { color: 'cyan' }));
    if (vm.git.changedFiles > 0) {
      children.push(createUiTextNode(` ${vm.git.changedFiles}f`, { color: 'yellow' }));
    }
    for (const { text, color } of formatGitDiffParts(vm)) {
      children.push(createUiTextNode(` ${text}`, { color }));
    }
  }
  if (children.length === 0) return null;
  return { type: 'text', children };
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
  return { type: 'text', children };
}

function uiSeverityColor(severity: HudSeverity): UiTreeColor {
  return severity === 'danger' ? 'red' : severity === 'warning' ? 'yellow' : 'status-metadata';
}

function buildPermissionsNode(vm: SnapshotViewModel, useV2: boolean): UiTreeNode | null {
  if (vm.permissions === null) return null;
  const { label, severity } = vm.permissions;
  if (useV2) {
    return { type: 'badge', props: { color: severity }, children: [label] };
  }
  const color = uiSeverityColor(severity);
  return severity === 'info' ? createUiTextNode(label, { color }) : createUiTextNode(label, { color, weight: 'bold' });
}

function buildIdentityChildren(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('model')) {
    nodes.push(buildModelNode(vm));
  }

  if (segs.has('badges')) {
    const permNode = buildPermissionsNode(vm, useV2);
    if (permNode !== null) nodes.push(permNode);
  }

  if (segs.has('git')) {
    const loc = buildLocationNode(vm);
    if (loc !== null) nodes.push(loc);
  }

  if (segs.has('duration') && vm.elapsedSeconds !== null) {
    const dur = formatSessionElapsed(vm.elapsedSeconds);
    if (dur.length > 0) {
      nodes.push({
        type: 'text',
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
        nodes.push(createUiTextNode(`[${badge.label}]`, { color: uiSeverityColor(badge.severity), weight: 'bold' }));
      }
    }
  }

  return nodes;
}

function buildContextNode(vm: SnapshotViewModel): UiTreeNode {
  const d = describeContextDisplay(vm.context);
  const color = pctColorForUsed(d.clampedPercent);

  const children: UiTreeNode[] = [createUiTextNode('Context ', { color: 'status-metadata' })];
  if (d.filledText.length > 0) children.push(createUiTextNode(d.filledText, { color }));
  if (d.emptyText.length > 0) children.push(createUiTextNode(d.emptyText, { color: 'status-metadata' }));
  children.push(
    d.hasProgress
      ? createUiTextNode(` ${d.pctText}`, { color, weight: 'bold' })
      : createUiTextNode(` ${d.pctText}`, { color: 'status-metadata' }),
  );
  if (d.tokensText !== null) {
    children.push(createUiTextNode(` ${d.tokensText}`, { color: 'status-metadata' }));
  }
  return { type: 'text', children };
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
  return { type: 'text', children };
}

function buildUsageChildren(vm: SnapshotViewModel): UiTreeNode[] {
  const segs = vm.enabledSegments;
  const nodes: UiTreeNode[] = [];

  if (segs.has('context')) {
    nodes.push(buildContextNode(vm));
  }

  if (segs.has('quota') && vm.quota !== null) {
    const qNode = buildQuotaGroupNode(vm.quota.windows);
    if (qNode !== null) nodes.push(qNode);
  }

  if (segs.has('cost') && vm.cost !== null) {
    nodes.push({
      type: 'text',
      children: [
        createUiTextNode('cost ', { color: 'status-metadata' }),
        createUiTextNode(vm.cost.formatted, { color: 'magenta' }),
      ],
    });
  }
  return nodes;
}

function interleaveSeparators(nodes: readonly UiTreeNode[], inlineTextSep: boolean): UiTreeNode[] {
  const sepText = inlineTextSep ? ' │ ' : '│';
  const out: UiTreeNode[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (i > 0) out.push(createUiTextNode(sepText, { color: 'status-metadata' }));
    const item = nodes[i];
    if (item !== undefined) out.push(item);
  }
  return out;
}

function capStatuslineRows(rows: readonly UiTreeNode[][]): UiTreeNode[][] {
  if (rows.length <= MAX_UITREE_STATUSLINE_ROWS) return rows.map((r) => [...r]);
  const capped = rows.slice(0, MAX_UITREE_STATUSLINE_ROWS).map((r) => [...r]);
  const lastRow = capped[MAX_UITREE_STATUSLINE_ROWS - 1];
  if (lastRow !== undefined) {
    for (let i = MAX_UITREE_STATUSLINE_ROWS; i < rows.length; i += 1) {
      lastRow.push(...(rows[i] ?? []));
    }
  }
  return capped;
}

function collectLayoutRows(vm: SnapshotViewModel, useV2: boolean, maxInlineItems?: number): UiTreeNode[][] {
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
      rows.push(...buildActivityRows(vm, maxInlineItems));
    } else if (!hasActivitySummary) {
      const items = buildDetailLineChildren(vm, lineId, maxInlineItems);
      if (items.length > 0) rows.push(items);
    }
  }
  return rows;
}

/** Job rows take the place of every activity row, because the footer has no spare row. */
function collectAgentJobLayoutRows(vm: SnapshotViewModel, useV2: boolean): UiTreeNode[][] {
  const enabledLines = vm.enabledLines.filter((lineId) => lineId === 'identity' || lineId === 'usage');
  const rows = collectLayoutRows({ ...vm, enabledLines }, useV2);
  const budgetCols = Math.min(SAFE_JOB_ROW_COLS, resolveLineBudget(vm.config.termWidth));
  return [...rows, ...buildAgentJobUiRows(vm, SAFE_JOB_LAYOUT_ROWS - rows.length, budgetCols)];
}

export function renderMcpUiTree(vm: SnapshotViewModel): UiTreeNode | null {
  const useV2 = isSemverAtLeast(vm.cliVersion, MIN_MCP_V2_SEMVER[0], MIN_MCP_V2_SEMVER[1], MIN_MCP_V2_SEMVER[2]);
  const rows =
    vm.agentJobs.length > 0 ? collectAgentJobLayoutRows(vm, useV2) : capStatuslineRows(collectLayoutRows(vm, useV2));
  if (rows.length === 0) return null;

  if (useV2) {
    if (rows.length > 1) {
      const col: UiColNode = {
        type: 'col',
        props: { gap: 0 },
        children: rows.map((items) => ({
          type: 'row',
          props: { gap: 1, wrap: 'nowrap' },
          children: interleaveSeparators(items, false),
        })),
      };
      return enforceUiTreeCaps(col);
    }
    const singleRow: UiRowNode = {
      type: 'row',
      props: { gap: 1, wrap: 'wrap' },
      children: interleaveSeparators(rows[0] ?? [], false),
    };
    return enforceUiTreeCaps(singleRow);
  }

  // Baseline v1 (0.171-0.173) lacks `col`; nested `text` with `\n` hard breaks renders true
  // semantic rows in Codex `ui_tree/render/text.rs` (`InlineText::push_leaf` -> `PreparedText.lines`).
  const v1Children: UiTreeNode[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    if (i > 0) v1Children.push('\n');
    v1Children.push(...interleaveSeparators(rows[i] ?? [], true));
  }
  const v1Root: UiTextNode = { type: 'text', children: v1Children };
  return enforceUiTreeCaps(v1Root);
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
  return collectLayoutRows(vm, false, MAX_PLAIN_SUMMARY_INLINE_ITEMS)
    .map((items) => items.map((n) => extractUiNodeText(n)).join(' │ '))
    .filter((line) => line.length > 0)
    .join('\n');
}
