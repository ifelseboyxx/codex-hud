import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { runBarCommand } from '../src/cli/commands/bar.ts';
import { createDefaultHudConfig, resolveEffectiveConfig } from '../src/domain/config.ts';
import type { SessionState } from '../src/domain/session-state.ts';
import { buildSnapshotViewModel } from '../src/domain/view-model.ts';
import { STATUSLINE_META_KEY } from '../src/mcp/state-codec.ts';
import { createMcpStatuslineServer, STATUSLINE_RESOURCE_URI } from '../src/mcp/statusline-server.ts';
import { createRuntimeContext } from '../src/platform/runtime-context.ts';
import { stripAnsi } from '../src/render/ansi.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../src/render/preview-fixture.ts';
import { renderAnsiBar } from '../src/render/surfaces/ansi-bar.ts';
import { renderMarkdownSnapshot } from '../src/render/surfaces/markdown.ts';
import { renderMcpUiTree, type UiTreeNode } from '../src/render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../src/render/surfaces/tmux-bar.ts';
import { assertValidCodexUiTreeJson, renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';
import { assertInOrder, renderFiveSurfaces } from './lib/surface-parity-helpers.ts';

void describe('PARITY-PERMISSIONS: front-loaded permission indicator across all 5 surfaces and MCP live wire', () => {
  void it('places red YOLO indicator right after Model without adding rows across all 5 surfaces while keeping safe defaults silent', () => {
    const safeState = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 140,
      detectedColorMode: 'ansi16',
    });

    // Positive control: default on-request + workspace-write produces zero permission clutter.
    for (const [label, output] of renderFiveSurfaces(safeState, eff)) {
      assert.equal(output.includes('YOLO'), false, `${label}: safe default should omit YOLO`);
      assert.equal(output.includes('Full Access'), false, `${label}: safe default should omit Full Access`);
      assert.equal(output.includes('Auto-approve'), false, `${label}: safe default should omit Auto-approve`);
      assert.equal(output.includes('Read Only'), false, `${label}: safe default should omit Read Only`);
    }

    const yoloState: SessionState = {
      ...safeState,
      approvalPolicy: 'never',
      sandboxPolicy: 'danger-full-access',
    };
    const yoloVmV1 = buildSnapshotViewModel(yoloState, eff, PREVIEW_FIXTURE_NOW_MS);
    const yoloVmV2 = buildSnapshotViewModel({ ...yoloState, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS);

    const v1Tree = renderMcpUiTree(yoloVmV1);
    const v2Tree = renderMcpUiTree(yoloVmV2);
    const v1Json = JSON.stringify(v1Tree);
    const v2Json = JSON.stringify(v2Tree);
    assertValidCodexUiTreeJson(v1Json, { allowV2: false });
    assertValidCodexUiTreeJson(v2Json, { allowV2: true });
    assert.equal(renderCodexUiTreeText(v1Tree).split('\n').length, 3, 'v1 YOLO must not add an extra footer row');
    assert.equal(renderCodexUiTreeText(v2Tree).split('\n').length, 3, 'v2 YOLO must not add an extra footer row');
    assert.ok(v1Json.includes('"color":"red","weight":"bold"},"children":["⏵⏵ YOLO"]'), v1Json);
    assert.ok(v2Json.includes('{"type":"badge","props":{"color":"danger"},"children":["⏵⏵ YOLO"]}'), v2Json);

    for (const [label, output] of renderFiveSurfaces(yoloState, eff)) {
      assertInOrder(output, ['[gpt-5.3-codex ◕ high · Fast]', '⏵⏵ YOLO', 'codex-hud git:(main +!?$ ↑1)'], label);
    }

    assert.ok(renderTmuxBar(yoloVmV1).includes('#[fg=red,bold]⏵⏵ YOLO#[default]'));
    const md = renderMarkdownSnapshot(yoloVmV1);
    assert.ok(md.markdown.includes('- **Permissions**: `⏵⏵ YOLO` (approval: `never`, sandbox: `danger-full-access`)'));
    const mdLater = renderMarkdownSnapshot(buildSnapshotViewModel(yoloState, eff, PREVIEW_FIXTURE_NOW_MS + 60_000));
    assert.equal(mdLater.contentDigest, md.contentDigest);
    const mdBlankApproval = renderMarkdownSnapshot(
      buildSnapshotViewModel(
        { ...safeState, approvalPolicy: ' \x1b[31m ', sandboxPolicy: 'danger-full-access' },
        eff,
        PREVIEW_FIXTURE_NOW_MS,
      ),
    );
    assert.ok(mdBlankApproval.markdown.includes('- **Permissions**: `⏵ Full Access` (sandbox: `danger-full-access`)'));
    assert.equal(mdBlankApproval.markdown.includes('approval:'), false);

    // Narrow S2 keeps YOLO on line 1 right after Model so it is never truncated behind tail perf/badges.
    const narrowEff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 72,
      detectedColorMode: 'none',
    });
    const narrowFirstLine = stripAnsi(
      renderAnsiBar(buildSnapshotViewModel(yoloState, narrowEff, PREVIEW_FIXTURE_NOW_MS)),
    ).split('\n')[0];
    assert.ok(narrowFirstLine !== undefined && narrowFirstLine.includes('⏵⏵ YOLO'), narrowFirstLine);
  });

  void it('renders Full Access, Auto-approve, and Read Only modes with consistent severity styling across all 5 surfaces', () => {
    const base = createPreviewSessionState();
    const eff = resolveEffectiveConfig(createDefaultHudConfig('full'), {
      termWidth: 160,
      detectedColorMode: 'ansi16',
    });
    const cases = [
      {
        approvalPolicy: 'on-request',
        sandboxPolicy: 'danger-full-access',
        expectedLabel: '⏵ Full Access',
        tmuxStyle: 'fg=yellow,bold',
        v2Color: 'warning',
      },
      {
        approvalPolicy: 'never',
        sandboxPolicy: 'workspace-write',
        expectedLabel: '⏵ Auto-approve',
        tmuxStyle: 'fg=yellow,bold',
        v2Color: 'warning',
      },
      {
        approvalPolicy: 'on-request',
        sandboxPolicy: 'read-only',
        expectedLabel: 'Read Only',
        tmuxStyle: 'fg=colour245',
        v2Color: 'info',
      },
    ] as const;

    for (const tc of cases) {
      const state: SessionState = {
        ...base,
        approvalPolicy: tc.approvalPolicy,
        sandboxPolicy: tc.sandboxPolicy,
      };
      const vm = buildSnapshotViewModel(state, eff, PREVIEW_FIXTURE_NOW_MS);
      const vmV2 = buildSnapshotViewModel({ ...state, cliVersion: '0.174.0' }, eff, PREVIEW_FIXTURE_NOW_MS);
      assert.ok(renderTmuxBar(vm).includes(`#[${tc.tmuxStyle}]${tc.expectedLabel}#[default]`));
      assert.ok(
        JSON.stringify(renderMcpUiTree(vmV2)).includes(
          `{"type":"badge","props":{"color":"${tc.v2Color}"},"children":["${tc.expectedLabel}"]}`,
        ),
      );
      for (const [label, output] of renderFiveSurfaces(state, eff)) {
        assertInOrder(
          output,
          ['[gpt-5.3-codex ◕ high · Fast]', tc.expectedLabel, 'codex-hud git:(main +!?$ ↑1)'],
          `${label} (${tc.expectedLabel})`,
        );
      }
    }
  });

  void it('front-loads YOLO before location in the supplement preset across all 5 surfaces', () => {
    const yoloState: SessionState = {
      ...createPreviewSessionState(),
      approvalPolicy: 'never',
      sandboxPolicy: 'danger-full-access',
    };
    const suppEff = resolveEffectiveConfig(createDefaultHudConfig('supplement'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(yoloState, suppEff)) {
      assertInOrder(output, ['⏵⏵ YOLO', 'codex-hud git:(main +!?$ ↑1)'], `supplement ${label}`);
    }
  });

  void it('hides YOLO in zen preset and when the badges segment is disabled across all 5 surfaces', () => {
    const yoloState: SessionState = {
      ...createPreviewSessionState(),
      approvalPolicy: 'never',
      sandboxPolicy: 'danger-full-access',
    };
    const zenEff = resolveEffectiveConfig(createDefaultHudConfig('zen'), {
      termWidth: 160,
      detectedColorMode: 'none',
    });
    for (const [label, output] of renderFiveSurfaces(yoloState, zenEff)) {
      assert.equal(output.includes('YOLO'), false, `zen ${label} must hide YOLO`);
    }

    const noBadgesCfg = {
      ...createDefaultHudConfig('full'),
      segments: ['model', 'git', 'duration', 'perf', 'context', 'quota'] as const,
    };
    const noBadgesEff = resolveEffectiveConfig(noBadgesCfg, { termWidth: 160, detectedColorMode: 'none' });
    for (const [label, output] of renderFiveSurfaces(yoloState, noBadgesEff)) {
      assert.equal(output.includes('YOLO'), false, `no-badges ${label} must hide YOLO`);
    }
  });

  void it('reflects live Codex --yolo MCP StatuslineState immediately, clears on default, and leaves Codex Home untouched', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-mcp-yolo-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudHome = path.join(base, 'hud');
      mkdirSync(codexHome, { recursive: true });
      const beforeCodexEntries = readdirSync(codexHome).sort();

      const ctx = createRuntimeContext({
        cwd: base,
        homedir: base,
        env: {
          HOME: base,
          USERPROFILE: base,
          APPDATA: hudHome,
          LOCALAPPDATA: hudHome,
          CODEX_HOME: codexHome,
          XDG_CONFIG_HOME: hudHome,
          XDG_CACHE_HOME: hudHome,
        },
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        nowMs: () => PREVIEW_FIXTURE_NOW_MS,
      });
      const server = createMcpStatuslineServer(ctx, { enrichmentIntervalMs: 60_000 });
      try {
        const readTree = (approval: unknown, permissions: unknown): UiTreeNode | null => {
          const res = server.handleRpcMethod('resources/read', {
            uri: STATUSLINE_RESOURCE_URI,
            _meta: {
              [STATUSLINE_META_KEY]: {
                app: { cli_version: '0.172.0', display_mode: 'standard' },
                account: { rate_limits: [] },
                thread: {
                  id: 'live-yolo-thread',
                  name: null,
                  agent: { state: 'ready' },
                  model: { display_name: 'gpt-5.4', provider: 'openai', reasoning_level: 'high' },
                  workspace: { cwd: '/workspace/demo' },
                  usage: { context: {} },
                  approval,
                  permissions,
                },
              },
            },
          }) as { contents: Array<{ text: string }> };
          const rawText = res.contents[0]?.text ?? 'null';
          assertValidCodexUiTreeJson(rawText, { allowV2: false });
          return JSON.parse(rawText) as UiTreeNode | null;
        };

        const yoloTree = readTree(
          { policy: 'never', reviewer: 'user' },
          { display_name: 'Full Access', type: 'disabled' },
        );
        const yoloText = renderCodexUiTreeText(yoloTree);
        assertInOrder(yoloText, ['[gpt-5.4 ◕ high]', '⏵⏵ YOLO', 'demo'], 'live MCP YOLO');

        const defaultTree = readTree(
          { policy: 'on-request', reviewer: 'user' },
          {
            display_name: 'Default',
            type: 'managed',
            file_system: { type: 'restricted' },
            network: 'restricted',
          },
        );
        const defaultText = renderCodexUiTreeText(defaultTree);
        assert.equal(defaultText.includes('YOLO'), false, `expected YOLO cleared after /permissions:\n${defaultText}`);
        assert.deepEqual(readdirSync(codexHome).sort(), beforeCodexEntries);
      } finally {
        server.close();
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('emits permissions in bar --json output for both safe defaults and YOLO sessions without touching Codex Home', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-bar-json-perms-'));
    try {
      const codexHome = path.join(base, 'codex');
      const hudHome = path.join(base, 'hud');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });

      const rolloutPath = path.join(dayDir, 'rollout-2026-11-28T10-00-00-json-perms.jsonl');
      const runJson = (approvalPolicy: string, sandboxType: string): Record<string, unknown> => {
        writeFileSync(
          rolloutPath,
          [
            JSON.stringify({
              timestamp: '2026-11-28T10:00:00.000Z',
              type: 'session_meta',
              payload: { id: 'json-perms', cwd: base },
            }),
            JSON.stringify({
              timestamp: '2026-11-28T10:00:01.000Z',
              type: 'turn_context',
              payload: {
                model: 'gpt-5.4',
                approval_policy: approvalPolicy,
                sandbox_policy: { type: sandboxType },
              },
            }),
          ].join('\n') + '\n',
          'utf8',
        );
        const beforeEntries = readdirSync(dayDir).sort();
        const chunks: string[] = [];
        const stdout = new PassThrough();
        stdout.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
        });
        const ctx = createRuntimeContext({
          cwd: base,
          homedir: base,
          env: {
            HOME: base,
            USERPROFILE: base,
            APPDATA: hudHome,
            LOCALAPPDATA: hudHome,
            CODEX_HOME: codexHome,
            XDG_CONFIG_HOME: hudHome,
            XDG_CACHE_HOME: hudHome,
          },
          stdin: new PassThrough(),
          stdout,
          stderr: new PassThrough(),
          nowMs: () => PREVIEW_FIXTURE_NOW_MS,
        });
        const rc = runBarCommand('bar', ['--json', '--cwd', base], ctx);
        assert.equal(rc, 0);
        assert.deepEqual(readdirSync(dayDir).sort(), beforeEntries);
        return JSON.parse(chunks.join('')) as Record<string, unknown>;
      };

      const safeJson = runJson('on-request', 'workspace-write');
      assert.equal(safeJson.permissions, null);

      const yoloJson = runJson('never', 'danger-full-access');
      assert.deepEqual(yoloJson.permissions, { mode: 'yolo', label: '⏵⏵ YOLO', severity: 'danger' });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
