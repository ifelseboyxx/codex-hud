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
  UITREE_MAX_JSON_BYTES,
  UITREE_MAX_NODES,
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

  void it('enforces UiTree 256-node, 64KiB, http(s)-only link, and >=0.174.0 v2 gating', () => {
    const base = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'));

    // 0.172.0 must emit baseline row (no col/badge).
    const tree172 = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, cliVersion: '0.172.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
    );
    assert.ok(tree172 !== null && tree172.type === 'row');

    // 0.174.0 unlocks v2 col layout.
    const tree174 = renderMcpUiTree(
      buildSnapshotViewModel({ ...base, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS),
    );
    assert.ok(tree174 !== null && tree174.type === 'col');

    // Oversized node tree and file:/// link are sanitized within hard caps.
    const hugeTree: UiTreeNode = {
      type: 'row',
      children: [
        { type: 'link', text: 'bad', href: 'file:///etc/passwd' },
        ...Array.from({ length: 400 }, (_, idx): UiTreeNode => ({ type: 'text', text: `node-${idx}` })),
      ],
    };
    const capped = enforceUiTreeCaps(hugeTree);
    assert.ok(capped !== null);
    const stats = measureUiTree(capped);
    assert.ok(stats.nodes <= UITREE_MAX_NODES);
    assert.ok(stats.jsonBytes <= UITREE_MAX_JSON_BYTES);
    assert.equal(JSON.stringify(capped).includes('file:///'), false);

    // Invalid http(s) URL with whitespace/control chars downgrades to plain text.
    const badHttp = enforceUiTreeCaps({
      type: 'row',
      children: [{ type: 'link', text: 'click', href: 'https://evil.example/\ninjected' }],
    });
    assert.ok(badHttp !== null && badHttp.type === 'row');
    assert.equal(badHttp.children[0]?.type, 'text');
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
