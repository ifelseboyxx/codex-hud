/* @host-contract
 * Codex CLI MCP Statusline UiTree types and hard decode caps (docs/host-contracts.md §1):
 * - Matches ui_tree.rs / statusline.d.ts #[serde(deny_unknown_fields)] schema.
 * - Enforces <= 64 KiB JSON, <= 256 non-null nodes (including string leaves & badge labels),
 *   depth <= 16 (root at 0), <= 16 KiB total UTF-8 leaf text, and http(s)-only link.props.href <= 8 KiB.
 */
import { hasBidiOrSpoofControl, hasC0C1ControlChars, truncatePlainChars } from '../../domain/text.ts';

export const UITREE_MAX_JSON_BYTES: number = 64 * 1024;
export const UITREE_MAX_NODES: number = 256;
export const UITREE_MAX_DEPTH: number = 16;
export const UITREE_MAX_TEXT_BYTES: number = 16 * 1024;
const UITREE_MAX_LINK_BYTES = 8 * 1024;
const FALLBACK_LABEL_MAX_BYTES = 128;
const LINK_TITLE_MAX_CHARS = 256;

export type UiTreeStatusColor =
  | 'status-model'
  | 'status-path'
  | 'status-branch'
  | 'status-state'
  | 'status-usage'
  | 'status-limit'
  | 'status-metadata'
  | 'status-mode'
  | 'status-thread'
  | 'status-progress';

export type UiTreeColor =
  | 'primary'
  | 'surface'
  | 'accent'
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | UiTreeStatusColor
  | `#${string}`;

export type UiTreeBadgeTone = 'secondary' | 'info' | 'success' | 'warning' | 'danger';

export interface UiTextProps {
  readonly color?: UiTreeColor;
  readonly weight?: 'normal' | 'bold';
  readonly italic?: boolean;
  readonly underline?: boolean;
}

export interface UiTextNode {
  readonly type: 'text';
  readonly props?: UiTextProps;
  readonly children: readonly (UiTreeNode | null)[];
}

export interface UiLinkProps {
  readonly href: string;
  readonly title?: string;
}

export interface UiLinkNode {
  readonly type: 'link';
  readonly props: UiLinkProps;
  readonly children: readonly (UiTreeNode | null)[];
}

export interface UiBadgeProps {
  readonly color?: UiTreeBadgeTone;
}

export interface UiBadgeNode {
  readonly type: 'badge';
  readonly props?: UiBadgeProps;
  readonly children: readonly [string];
}

export interface UiRowProps {
  readonly gap: number;
  readonly background?: UiTreeColor;
  readonly wrap?: 'nowrap' | 'wrap';
}

export interface UiRowNode {
  readonly type: 'row';
  readonly props: UiRowProps;
  readonly children: readonly (UiTreeNode | null)[];
}

export interface UiColProps {
  readonly gap: number;
}

export interface UiColNode {
  readonly type: 'col';
  readonly props: UiColProps;
  readonly children: readonly (UiTreeNode | null)[];
}

export type UiTreeNode = UiTextNode | UiLinkNode | UiBadgeNode | UiRowNode | UiColNode | string;

export interface UiTreeStats {
  readonly nodes: number;
  readonly maxDepth: number;
  readonly textBytes: number;
  readonly jsonBytes: number;
}

const VALID_NAMED_COLORS: ReadonlySet<string> = new Set([
  'primary',
  'surface',
  'accent',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'status-model',
  'status-path',
  'status-branch',
  'status-state',
  'status-usage',
  'status-limit',
  'status-metadata',
  'status-mode',
  'status-thread',
  'status-progress',
]);
const VALID_BADGE_TONES: ReadonlySet<string> = new Set(['secondary', 'info', 'success', 'warning', 'danger']);
const HEX_RGB_RE = /^#[0-9a-fA-F]{6}$/;

function isValidUiColor(value: unknown): value is UiTreeColor {
  return typeof value === 'string' && (VALID_NAMED_COLORS.has(value) || HEX_RGB_RE.test(value));
}

function normalizeGap(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  const trunc = Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(value));
  return trunc === 0 ? 0 : trunc;
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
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
  if (hasC0C1ControlChars(href) || hasBidiOrSpoofControl(href) || /\s/.test(href)) return false;
  if (Buffer.byteLength(href, 'utf8') > UITREE_MAX_LINK_BYTES) return false;
  try {
    const parsed = new URL(href);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function createUiTextNode(text: string, props?: UiTextProps): UiTextNode {
  return props !== undefined ? { type: 'text', props, children: [text] } : { type: 'text', children: [text] };
}

function sanitizeTextProps(raw?: UiTextProps): UiTextProps | undefined {
  if (!raw) return undefined;
  const color = isValidUiColor(raw.color) ? raw.color : undefined;
  const weight = raw.weight === 'bold' || raw.weight === 'normal' ? raw.weight : undefined;
  const italic = typeof raw.italic === 'boolean' ? raw.italic : undefined;
  const underline = typeof raw.underline === 'boolean' ? raw.underline : undefined;
  if (color === undefined && weight === undefined && italic === undefined && underline === undefined) {
    return undefined;
  }
  return {
    ...(color !== undefined ? { color } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(italic !== undefined ? { italic } : {}),
    ...(underline !== undefined ? { underline } : {}),
  };
}

interface SanitizeBudget {
  remainingNodes: number;
  remainingTextBytes: number;
}

function sanitizeNode(node: UiTreeNode | null, depth: number, budget: SanitizeBudget): UiTreeNode | null {
  if (node === null) return null;

  if (typeof node === 'string') {
    if (depth > UITREE_MAX_DEPTH || budget.remainingNodes <= 0) return null;
    const text = truncateUtf8Bytes(node, budget.remainingTextBytes);
    if (node.length > 0 && text.length === 0) return null;
    budget.remainingNodes -= 1;
    budget.remainingTextBytes -= Buffer.byteLength(text, 'utf8');
    return text;
  }

  if (node.type === 'badge') {
    if (depth + 1 > UITREE_MAX_DEPTH || budget.remainingNodes < 2) return null;
    const rawLabel = node.children[0] ?? '';
    const label = truncateUtf8Bytes(rawLabel, budget.remainingTextBytes);
    if (rawLabel.length > 0 && label.length === 0) return null;
    budget.remainingNodes -= 2;
    budget.remainingTextBytes -= Buffer.byteLength(label, 'utf8');
    const color =
      node.props?.color !== undefined && VALID_BADGE_TONES.has(node.props.color) ? node.props.color : undefined;
    return color !== undefined
      ? { type: 'badge', props: { color }, children: [label] }
      : { type: 'badge', children: [label] };
  }

  if (depth >= UITREE_MAX_DEPTH || budget.remainingNodes < 2) return null;
  budget.remainingNodes -= 1;

  const nextChildren: UiTreeNode[] = [];
  for (const child of node.children) {
    if (budget.remainingNodes <= 0) break;
    const cleaned = sanitizeNode(child, depth + 1, budget);
    if (cleaned !== null) nextChildren.push(cleaned);
  }
  if (nextChildren.length === 0) {
    budget.remainingNodes += 1;
    return null;
  }

  if (node.type === 'text') {
    while (nextChildren.length > 0 && nextChildren[nextChildren.length - 1] === '\n') {
      nextChildren.pop();
    }
    if (nextChildren.length === 0) {
      budget.remainingNodes += 1;
      return null;
    }
    const props = sanitizeTextProps(node.props);
    return props !== undefined
      ? { type: 'text', props, children: nextChildren }
      : { type: 'text', children: nextChildren };
  }

  if (node.type === 'link') {
    if (!isSafeHttpHref(node.props.href)) {
      return { type: 'text', children: nextChildren };
    }
    const cleanTitle =
      typeof node.props.title === 'string' ? truncatePlainChars(node.props.title, LINK_TITLE_MAX_CHARS) : '';
    return {
      type: 'link',
      props: cleanTitle.length > 0 ? { href: node.props.href, title: cleanTitle } : { href: node.props.href },
      children: nextChildren,
    };
  }

  if (node.type === 'row') {
    const background = isValidUiColor(node.props.background) ? node.props.background : undefined;
    const wrap = node.props.wrap === 'wrap' || node.props.wrap === 'nowrap' ? node.props.wrap : undefined;
    return {
      type: 'row',
      props: {
        gap: normalizeGap(node.props.gap),
        ...(background !== undefined ? { background } : {}),
        ...(wrap !== undefined ? { wrap } : {}),
      },
      children: nextChildren,
    };
  }

  return {
    type: 'col',
    props: { gap: normalizeGap(node.props.gap) },
    children: nextChildren,
  };
}

export function measureUiTree(node: UiTreeNode | null): UiTreeStats {
  if (node === null) return { nodes: 0, maxDepth: 0, textBytes: 0, jsonBytes: 4 };
  let nodes = 0;
  let maxDepth = 0;
  let textBytes = 0;
  const walk = (cur: UiTreeNode | null, depth: number): void => {
    if (cur === null) return;
    if (typeof cur === 'string') {
      nodes += 1;
      if (depth > maxDepth) maxDepth = depth;
      textBytes += Buffer.byteLength(cur, 'utf8');
      return;
    }
    if (cur.type === 'badge') {
      nodes += 2;
      if (depth + 1 > maxDepth) maxDepth = depth + 1;
      textBytes += Buffer.byteLength(cur.children[0], 'utf8');
      return;
    }
    nodes += 1;
    if (depth > maxDepth) maxDepth = depth;
    for (const child of cur.children) walk(child, depth + 1);
  };
  walk(node, 0);
  return { nodes, maxDepth, textBytes, jsonBytes: Buffer.byteLength(JSON.stringify(node), 'utf8') };
}

export function createFallbackUiTree(label: string = 'codex-hud'): UiTreeNode {
  return truncateUtf8Bytes(label, FALLBACK_LABEL_MAX_BYTES);
}

export function enforceUiTreeCaps(node: UiTreeNode | null): UiTreeNode | null {
  if (node === null) return null;
  const capped = sanitizeNode(node, 0, {
    remainingNodes: UITREE_MAX_NODES,
    remainingTextBytes: UITREE_MAX_TEXT_BYTES,
  });
  if (capped === null) return null;
  if (Buffer.byteLength(JSON.stringify(capped), 'utf8') <= UITREE_MAX_JSON_BYTES) return capped;
  return createFallbackUiTree('codex-hud');
}
