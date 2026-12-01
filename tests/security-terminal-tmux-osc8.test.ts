import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { createWorkspaceRegularFileChecker } from '../src/platform/safe-path.ts';
import { stripAnsi, truncateToWidth } from '../src/render/ansi.ts';
import { resolveMarkdownFileTargetLink, toSafeLocalFileUri, wrapOsc8Link } from '../src/render/file-link.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../src/render/surfaces/ansi-bar.ts';
import { renderMarkdownSnapshot } from '../src/render/surfaces/markdown.ts';
import {
  enforceUiTreeCaps,
  measureUiTree,
  renderMcpUiTree,
  UITREE_MAX_DEPTH,
  UITREE_MAX_JSON_BYTES,
  UITREE_MAX_NODES,
  UITREE_MAX_TEXT_BYTES,
  type UiTreeNode,
} from '../src/render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../src/render/surfaces/tmux-bar.ts';

void describe('security: terminal ANSI, tmux format injection, OSC 8 file links, and UiTree caps', () => {
  void it('strips adversarial ANSI/OSC/bidi sequences and neutralizes tmux format injection', () => {
    const base = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), { detectedColorMode: 'ansi16' });

    // Positive control: normal branch and CJK title pass cleanly.
    const okVm = buildSnapshotViewModel(
      { ...base, git: { ...base.git!, branch: 'feat/中文分支-ok' } },
      eff,
      PREVIEW_FIXTURE_NOW_MS,
    );
    assert.match(renderTmuxBar(okVm), /feat\/中文分支-ok/);

    // Adversarial payload in branch name and tool name.
    const evilVm = buildSnapshotViewModel(
      {
        ...base,
        git: { ...base.git!, branch: 'main\x1b]52;c;cHdu\x07\u202e#(touch /tmp/pwn)#[bg=red]' },
        tools: [
          {
            id: 'evil-1',
            name: 'exec\x9b31m#(id)',
            target: null,
            status: 'running',
            startedAtMs: PREVIEW_FIXTURE_NOW_MS,
            completedAtMs: null,
            durationMs: null,
          },
        ],
      },
      eff,
      PREVIEW_FIXTURE_NOW_MS,
    );

    const ansiOut = renderAnsiBar(evilVm);
    assert.equal(ansiOut.includes(']52;'), false);
    assert.equal(ansiOut.includes('\u202e'), false);

    const tmuxOut = renderTmuxBar(evilVm);
    assert.equal(tmuxOut.includes(']52;'), false);
    assert.equal(tmuxOut.includes('\u202e'), false);
    assert.equal(tmuxOut.includes('##(touch /tmp/pwn)'), true);
    assert.equal(tmuxOut.includes('##[bg=red]'), true);
    assert.equal(/[^#]#\(touch/.test(tmuxOut), false);
  });

  void it('allows verified regular workspace file links while blocking UNC, schemes, traversal, and symlinks', () => {
    const ws = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-osc8-'));
    const outside = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-out-'));
    try {
      const normalFile = path.join(ws, 'app.ts');
      const secretFile = path.join(outside, 'secret.txt');
      writeFileSync(normalFile, 'export const a = 1;\n');
      writeFileSync(secretFile, 'top-secret\n');

      const checker = createWorkspaceRegularFileChecker(ws);

      // Positive controls.
      const normalUri = resolveMarkdownFileTargetLink('app.ts:10:2', ws, checker);
      assert.ok(normalUri !== null && normalUri.startsWith('file:///') && normalUri.endsWith('#L10C2'));
      if (process.platform !== 'win32') {
        const colonFile = path.join(ws, 'foo:12');
        writeFileSync(colonFile, 'literal colon\n');
        const colonUri = resolveMarkdownFileTargetLink('foo:12', ws, checker);
        assert.ok(colonUri !== null && colonUri.includes('foo%3A12') && !colonUri.includes('#L12'));
      }

      // Blocked vectors.
      assert.equal(toSafeLocalFileUri('\\\\evil\\share\\a.txt'), null);
      assert.equal(toSafeLocalFileUri('//evil/share/a.txt'), null);
      assert.equal(resolveMarkdownFileTargetLink('javascript:alert(1)', ws, checker), null);
      assert.equal(resolveMarkdownFileTargetLink('https://evil.example/a', ws, checker), null);
      assert.equal(resolveMarkdownFileTargetLink(`../${path.basename(outside)}/secret.txt`, ws, checker), null);

      if (process.platform !== 'win32') {
        const symInside = path.join(ws, 'escape.txt');
        symlinkSync(secretFile, symInside);
        assert.equal(resolveMarkdownFileTargetLink('escape.txt', ws, checker), null);
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  void it('enforces UiTree 256-node, 16KiB-text, 64KiB-json, http(s)-only link, and >=0.174.0 v2 gating', () => {
    const base = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));

    // 0.172.0 emits baseline v1 multi-line text with '\n' breaks (no v2 col/badge).
    const tree172 = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, cliVersion: '0.172.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
    );
    assert.ok(tree172 !== null && typeof tree172 !== 'string' && tree172.type === 'text');
    assert.ok(tree172.children.includes('\n'));
    const json172 = JSON.stringify(tree172);
    assert.equal(json172.includes('"type":"col"'), false);
    assert.equal(json172.includes('"type":"badge"'), false);

    // 0.174.0 unlocks v2 col + badge layout using props.color and children:[string].
    const tree174 = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
    );
    assert.ok(tree174 !== null && typeof tree174 !== 'string' && tree174.type === 'col');
    assert.equal(tree174.props.gap, 0);

    // Oversized node tree, cumulative >16KiB leaf text, and file:/// link are sanitized within hard caps.
    const hugeTree: UiTreeNode = {
      type: 'row',
      props: { gap: 1, wrap: 'wrap' },
      children: [
        { type: 'link', props: { href: 'file:///etc/passwd' }, children: ['bad'] },
        ...Array.from({ length: 400 }, (_, idx): UiTreeNode => ({
          type: 'text',
          children: [`node-${idx}-${'x'.repeat(200)}`],
        })),
      ],
    };
    const capped = enforceUiTreeCaps(hugeTree);
    assert.ok(capped !== null);
    const stats = measureUiTree(capped);
    assert.ok(stats.nodes <= UITREE_MAX_NODES);
    assert.ok(stats.maxDepth <= UITREE_MAX_DEPTH);
    assert.ok(stats.textBytes <= UITREE_MAX_TEXT_BYTES);
    assert.ok(stats.jsonBytes <= UITREE_MAX_JSON_BYTES);
    assert.equal(JSON.stringify(capped).includes('file:///'), false);

    // Positive control: safe https link survives with sanitized title.
    const validLinkTree = enforceUiTreeCaps({
      type: 'row',
      props: { gap: -0 },
      children: [
        {
          type: 'link',
          props: { href: 'https://example.com/docs', title: 'Docs\x1b[31m' },
          children: ['Read docs'],
        },
      ],
    });
    assert.ok(validLinkTree !== null && typeof validLinkTree !== 'string' && validLinkTree.type === 'row');
    assert.equal(Object.is(validLinkTree.props.gap, 0), true);
    const okLink = validLinkTree.children[0];
    assert.ok(okLink !== null && okLink !== undefined && typeof okLink !== 'string' && okLink.type === 'link');
    assert.equal(okLink.props.href, 'https://example.com/docs');
    assert.equal(okLink.props.title, 'Docs');

    // Invalid http(s) URLs (control/whitespace, bidi \u200e, >8KiB) downgrade to plain text elements.
    const badHttp = enforceUiTreeCaps({
      type: 'row',
      props: { gap: -5 },
      children: [
        { type: 'link', props: { href: 'https://evil.example/\ninjected' }, children: ['click'] },
        { type: 'link', props: { href: 'https://evil.example/\u200espoof' }, children: ['bidi'] },
        { type: 'link', props: { href: `https://evil.example/${'a'.repeat(8500)}` }, children: ['long'] },
      ],
    });
    assert.ok(badHttp !== null && typeof badHttp !== 'string' && badHttp.type === 'row');
    assert.equal(badHttp.props.gap, 0);
    for (const child of badHttp.children) {
      assert.ok(child !== null && typeof child !== 'string' && child.type === 'text');
    }

    // Badge depth boundary: allowed at depth 15 (label at 16), dropped at depth 16 (label would be 17).
    let deep15: UiTreeNode = { type: 'badge', props: { color: 'info' }, children: ['ok'] };
    for (let i = 0; i < 15; i += 1) deep15 = { type: 'row', props: { gap: 0 }, children: [deep15] };
    const capped15 = enforceUiTreeCaps(deep15);
    assert.ok(capped15 !== null && measureUiTree(capped15).maxDepth === 16);

    const deep16: UiTreeNode = { type: 'row', props: { gap: 0 }, children: [deep15] };
    assert.equal(enforceUiTreeCaps(deep16), null);

    // Exhausted 16KiB text budget drops subsequent non-empty nodes instead of emitting empty string leaves.
    const textExhaust = enforceUiTreeCaps({
      type: 'row',
      props: { gap: 1 },
      children: [
        { type: 'text', children: ['a'.repeat(UITREE_MAX_TEXT_BYTES)] },
        { type: 'badge', props: { color: 'warning' }, children: ['dropped'] },
      ],
    });
    assert.ok(textExhaust !== null && typeof textExhaust !== 'string' && textExhaust.type === 'row');
    assert.equal(textExhaust.children.length, 1);
    assert.equal(measureUiTree(textExhaust).textBytes, UITREE_MAX_TEXT_BYTES);
  });

  void it('escapes Markdown links/HTML/backticks, strips non-SGR CSI in truncateToWidth, and guards wrapOsc8Link', () => {
    // Non-SGR CSI (clear screen) and C1 CSI never survive stripAnsi or truncateToWidth.
    assert.equal(stripAnsi('\x1b[2Jhello\x9b31m!'), 'hello!');
    assert.equal(truncateToWidth('\x1b[2Jhi', 20), 'hi');
    assert.equal(truncateToWidth('\x1b[2Jhello world', 5), 'hell…');

    // wrapOsc8Link rejects non-file URIs and control chars.
    assert.equal(wrapOsc8Link('label', 'https://evil.example/x'), 'label');
    assert.equal(wrapOsc8Link('label', 'file:///tmp/a\x1b]52;c;x'), 'label');
    assert.ok(wrapOsc8Link('label', 'file:///tmp/ok.md').includes('\x1b]8;;file:///tmp/ok.md'));

    // Markdown escapes links, raw HTML, and fenced backticks across untrusted metadata.
    const base = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const evilVm = buildSnapshotViewModel(
      {
        ...base,
        threadTitle: '[pwn](https://evil.example) <script>alert(1)</script> ``code``',
        tools: [
          {
            id: 't-md',
            name: 'exec`break`',
            target: 'file](https://evil.example)',
            status: 'completed',
            startedAtMs: PREVIEW_FIXTURE_NOW_MS - 100,
            completedAtMs: PREVIEW_FIXTURE_NOW_MS,
            durationMs: 100,
          },
        ],
      },
      eff,
      PREVIEW_FIXTURE_NOW_MS,
    );
    const md = renderMarkdownSnapshot(evilVm).markdown;
    assert.equal(md.includes('[pwn](https://evil.example)'), false);
    assert.equal(md.includes('<script>'), false);
    assert.ok(md.includes('\\[pwn\\]\\(https://evil.example\\)'));
    assert.ok(md.includes('``exec`break` ``') || md.includes('`` exec`break` ``'));
  });
});
