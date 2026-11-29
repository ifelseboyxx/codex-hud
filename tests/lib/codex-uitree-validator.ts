import assert from 'node:assert/strict';

import { hasBidiOrSpoofControl, hasC0C1ControlChars } from '../../src/domain/text.ts';
import {
  UITREE_MAX_DEPTH,
  UITREE_MAX_JSON_BYTES,
  UITREE_MAX_NODES,
  UITREE_MAX_TEXT_BYTES,
  type UiTreeNode,
} from '../../src/render/surfaces/mcp-uitree.ts';

const UITREE_MAX_LINK_BYTES = 8 * 1024;
const CODEX_V1_COLORS: ReadonlySet<string> = new Set([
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
const CODEX_BADGE_COLORS: ReadonlySet<string> = new Set(['secondary', 'info', 'success', 'warning', 'danger']);
const CODEX_HEX_RGB_RE = /^#[0-9a-fA-F]{6}$/;

function isValidCodexColor(value: unknown): boolean {
  return typeof value === 'string' && (CODEX_V1_COLORS.has(value) || CODEX_HEX_RGB_RE.test(value));
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    assert.ok(allowedSet.has(key), `${label}: unexpected field '${key}' rejected by Codex deny_unknown_fields`);
  }
}

function assertPlainProps(raw: unknown, label: string): Record<string, unknown> {
  assert.ok(typeof raw === 'object' && raw !== null && !Array.isArray(raw), `${label} must be a JSON object`);
  return raw as Record<string, unknown>;
}

function assertValidGap(value: unknown, label: string): void {
  assert.ok(
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER,
    `${label} must be a non-negative JS safe integer`,
  );
}

function assertValidHttpHref(href: unknown): void {
  assert.ok(typeof href === 'string', 'link.props.href must be a string');
  assert.equal(hasC0C1ControlChars(href), false, 'link.props.href must not contain control chars');
  assert.equal(hasBidiOrSpoofControl(href), false, 'link.props.href must not contain bidi/spoof chars');
  assert.equal(/\s/.test(href), false, 'link.props.href must not contain whitespace');
  assert.ok(Buffer.byteLength(href, 'utf8') <= UITREE_MAX_LINK_BYTES, 'link.props.href exceeds 8 KiB');
  const parsed = new URL(href);
  assert.ok(
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0,
    'link.props.href must be an absolute http(s) URL',
  );
}

export function assertValidCodexUiTreeJson(rawJson: string, options: { readonly allowV2: boolean }): void {
  assert.ok(Buffer.byteLength(rawJson, 'utf8') <= UITREE_MAX_JSON_BYTES, 'UiTree JSON exceeds 64 KiB');
  const root: unknown = JSON.parse(rawJson);
  if (root === null) return;

  let nodes = 0;
  let textBytes = 0;

  const visit = (node: unknown, depth: number): void => {
    if (node === null) return;
    if (typeof node === 'string') {
      assert.ok(depth <= UITREE_MAX_DEPTH, `string depth ${depth} exceeds ${UITREE_MAX_DEPTH}`);
      nodes += 1;
      assert.ok(nodes <= UITREE_MAX_NODES, `UiTree node count ${nodes} exceeds ${UITREE_MAX_NODES}`);
      textBytes += Buffer.byteLength(node, 'utf8');
      assert.ok(textBytes <= UITREE_MAX_TEXT_BYTES, `UiTree total leaf text bytes ${textBytes} exceeds 16 KiB`);
      return;
    }
    const obj = assertPlainProps(node, 'element');
    const type = obj.type;
    assert.ok(typeof type === 'string', 'element missing string type');

    if (type === 'badge') {
      assert.ok(options.allowV2, 'badge is v2-only (>= 0.174.0)');
      assertOnlyKeys(obj, ['type', 'props', 'children'], 'badge');
      assert.ok(depth + 1 <= UITREE_MAX_DEPTH, `badge depth ${depth + 1} exceeds ${UITREE_MAX_DEPTH}`);
      nodes += 2;
      assert.ok(nodes <= UITREE_MAX_NODES, `UiTree node count ${nodes} exceeds ${UITREE_MAX_NODES}`);
      if (obj.props !== undefined) {
        const props = assertPlainProps(obj.props, 'badge.props');
        assertOnlyKeys(props, ['color'], 'badge.props');
        if (props.color !== undefined) {
          assert.ok(typeof props.color === 'string' && CODEX_BADGE_COLORS.has(props.color), 'invalid badge color');
        }
      }
      assert.ok(
        Array.isArray(obj.children) && obj.children.length === 1 && typeof obj.children[0] === 'string',
        'badge.children must be [string]',
      );
      textBytes += Buffer.byteLength(obj.children[0], 'utf8');
      assert.ok(textBytes <= UITREE_MAX_TEXT_BYTES, `UiTree total leaf text bytes ${textBytes} exceeds 16 KiB`);
      return;
    }

    assert.ok(depth <= UITREE_MAX_DEPTH, `${type} depth ${depth} exceeds ${UITREE_MAX_DEPTH}`);
    nodes += 1;
    assert.ok(nodes <= UITREE_MAX_NODES, `UiTree node count ${nodes} exceeds ${UITREE_MAX_NODES}`);

    if (type === 'text') {
      assertOnlyKeys(obj, ['type', 'props', 'children'], 'text');
      if (obj.props !== undefined) {
        const props = assertPlainProps(obj.props, 'text.props');
        assertOnlyKeys(
          props,
          options.allowV2
            ? ['color', 'weight', 'italic', 'underline', 'preserveWhitespace', 'maxLines']
            : ['color', 'weight', 'italic', 'underline'],
          'text.props',
        );
        if (props.color !== undefined && props.color !== null) {
          assert.ok(isValidCodexColor(props.color), `invalid text.props.color ${JSON.stringify(props.color)}`);
        }
        if (props.weight !== undefined && props.weight !== null) {
          assert.ok(props.weight === 'normal' || props.weight === 'bold', 'invalid text.props.weight');
        }
        if (props.italic !== undefined && props.italic !== null) {
          assert.equal(typeof props.italic, 'boolean', 'text.props.italic must be boolean');
        }
        if (props.underline !== undefined && props.underline !== null) {
          assert.equal(typeof props.underline, 'boolean', 'text.props.underline must be boolean');
        }
      }
      assert.ok(Array.isArray(obj.children), 'text.children must be an array');
      for (const child of obj.children) visit(child, depth + 1);
      return;
    }

    if (type === 'row') {
      assertOnlyKeys(obj, ['type', 'props', 'children'], 'row');
      const props = assertPlainProps(obj.props, 'row.props');
      assertOnlyKeys(
        props,
        options.allowV2 ? ['gap', 'background', 'wrap', 'justify'] : ['gap', 'background', 'wrap'],
        'row.props',
      );
      assertValidGap(props.gap, 'row.props.gap');
      if (props.background !== undefined && props.background !== null) {
        assert.ok(isValidCodexColor(props.background), 'invalid row.props.background');
      }
      if (props.wrap !== undefined) {
        assert.ok(props.wrap === 'nowrap' || props.wrap === 'wrap', 'invalid row.props.wrap');
      }
      assert.ok(Array.isArray(obj.children), 'row.children must be an array');
      for (const child of obj.children) visit(child, depth + 1);
      return;
    }

    if (type === 'link') {
      assertOnlyKeys(obj, ['type', 'props', 'children'], 'link');
      const props = assertPlainProps(obj.props, 'link.props');
      assertOnlyKeys(props, ['href', 'title'], 'link.props');
      assertValidHttpHref(props.href);
      if (props.title !== undefined && props.title !== null) {
        assert.equal(typeof props.title, 'string', 'link.props.title must be string');
      }
      assert.ok(Array.isArray(obj.children), 'link.children must be an array');
      for (const child of obj.children) visit(child, depth + 1);
      return;
    }

    if (type === 'col') {
      assert.ok(options.allowV2, 'col is v2-only (>= 0.174.0)');
      assertOnlyKeys(obj, ['type', 'props', 'children'], 'col');
      const props = assertPlainProps(obj.props, 'col.props');
      assertOnlyKeys(props, ['gap'], 'col.props');
      assertValidGap(props.gap, 'col.props.gap');
      assert.ok(Array.isArray(obj.children), 'col.children must be an array');
      for (const child of obj.children) visit(child, depth + 1);
      return;
    }

    assert.fail(`unexpected UiNode type '${type}'`);
  };

  visit(root, 0);
}

class CodexInlineTextAccumulator {
  private readonly lines: string[] = [];
  private current = '';
  private pendingSpace = false;

  pushLeaf(raw: string): void {
    let start = 0;
    for (let i = 0; i <= raw.length; i += 1) {
      const ch = i < raw.length ? raw[i] : '';
      if (ch !== '' && ch !== ' ' && ch !== '\t' && ch !== '\n') continue;
      if (start < i) {
        if (this.pendingSpace) {
          this.current += ' ';
          this.pendingSpace = false;
        }
        this.current += raw.slice(start, i);
      }
      if (ch === '\n') {
        this.lines.push(this.current);
        this.current = '';
        this.pendingSpace = false;
      } else if (ch !== '' && this.current.length > 0) {
        this.pendingSpace = true;
      }
      start = i + 1;
    }
  }

  finish(): string {
    if (this.current.length > 0) {
      this.lines.push(this.current);
      this.current = '';
    }
    this.pendingSpace = false;
    return this.lines.splice(0).join('\n');
  }
}

function collectCodexInline(
  node: UiTreeNode | null,
  blocks: string[],
  line: string[],
  inline: CodexInlineTextAccumulator,
): void {
  if (node === null) return;
  if (typeof node === 'string') {
    inline.pushLeaf(node);
    return;
  }
  if (node.type === 'badge') {
    const label = node.children[0].trim().replace(/\s+/g, ' ');
    if (label.length > 0) inline.pushLeaf(label);
    return;
  }
  if (node.type === 'text' || node.type === 'link') {
    for (const child of node.children) collectCodexInline(child, blocks, line, inline);
    return;
  }
  const flushed = inline.finish();
  if (flushed.length > 0) line.push(flushed);
  const rendered = node.children.map((child) => renderCodexUiTreeText(child)).filter((part) => part.length > 0);
  if (node.type === 'row') {
    if (rendered.length > 0) line.push(rendered.join(' '.repeat(Math.max(0, node.props.gap))));
    return;
  }
  if (line.length > 0) {
    blocks.push(line.splice(0).join(''));
  }
  if (rendered.length > 0) {
    blocks.push(rendered.join('\n'.repeat(Math.max(0, node.props.gap) + 1)));
  }
}

/**
 * Models unbounded-width logical text preparation from `codex-rs/tui/src/ui_tree/render/{prepare,text}.rs`:
 * - Nested `text`/`link` children share one `InlineText` stream (inter-span spaces preserved).
 * - Each `row`/`col` child starts an isolated `InlineText` stream (leading/trailing spaces trimmed).
 * Intentionally excludes terminal viewport width wrapping and ellipsis truncation (`render.rs`).
 */
export function renderCodexUiTreeText(node: UiTreeNode | null): string {
  if (node === null) return '';
  const blocks: string[] = [];
  const line: string[] = [];
  const inline = new CodexInlineTextAccumulator();
  collectCodexInline(node, blocks, line, inline);
  const tail = inline.finish();
  if (tail.length > 0) line.push(tail);
  if (line.length > 0) blocks.push(line.join(''));
  return blocks.join('\n');
}
