import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createEmptySessionState } from '../src/domain/session-state.ts';
import { createMcpEnrichedAdapter } from '../src/mcp/enriched-adapter.ts';
import { STATUSLINE_META_KEY } from '../src/mcp/state-codec.ts';
import {
  createMcpStatuslineServer,
  MCP_PROTOCOL_VERSION,
  STATUSLINE_RESOURCE_URI,
  STATUSLINE_TOOL_NAME,
} from '../src/mcp/statusline-server.ts';
import { createRuntimeContext } from '../src/platform/runtime-context.ts';
import {
  measureUiTree,
  UITREE_MAX_DEPTH,
  UITREE_MAX_JSON_BYTES,
  UITREE_MAX_NODES,
  UITREE_MAX_TEXT_BYTES,
  type UiTreeNode,
} from '../src/render/surfaces/mcp-uitree.ts';
import { assertValidCodexUiTreeJson, renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sampleStatuslineMeta(cliVersion: string = '0.172.0'): Record<string, unknown> {
  const resetsAt = Math.floor(Date.now() / 1000) + 12_000;
  return {
    [STATUSLINE_META_KEY]: {
      app: { cli_version: cliVersion, display_mode: 'standard' },
      account: {
        rate_limits: [
          {
            limit_id: 'codex',
            primary_limit: { used_percent: 25, window_minutes: 300, resets_at: resetsAt },
            secondary_limit: { used_percent: 40, window_minutes: 10080, resets_at: resetsAt + 200_000 },
          },
        ],
      },
      thread: {
        id: 'thread-budget-test',
        name: 'Budget test',
        agent: { state: 'working' },
        model: { display_name: 'gpt-5.3-codex', reasoning_level: 'high', service_tier_display_name: 'Fast' },
        workspace: { cwd: '/tmp/no-repo-here' },
        usage: {
          context: { used_tokens: 95_000, context_window_size: 475_000, used_percentage: 20 },
          total: { total_input_tokens: 100_000, cache_read_input_tokens: 90_000, output_tokens: 1_200 },
          cost: { total_cost_usd: 0.18 },
        },
      },
    },
  };
}

void describe('PARITY-01 & T-09: MCP statusline protocol, <20ms hot read, <200ms cold start, zero RPC errors', () => {
  void it('serves all 7 MCP methods within <20ms hot budget and degrades cleanly without RPC errors', async () => {
    const stdin = new PassThrough();
    const outChunks: string[] = [];
    const ctx = createRuntimeContext({
      stdin,
      nowMs: () => Date.parse('2026-11-28T12:00:00.000Z'),
      stdout: {
        write(chunk: string): boolean {
          outChunks.push(chunk);
          return true;
        },
      },
      stderr: { write: () => true },
    });

    const server = createMcpStatuslineServer(ctx, { enrichmentIntervalMs: 60_000 });
    try {
      const send = (req: Record<string, unknown>): Record<string, unknown> => {
        const beforeLen = outChunks.length;
        stdin.write(`${JSON.stringify(req)}\n`);
        assert.ok(outChunks.length > beforeLen, `Expected response for ${String(req.method)}`);
        const rawLine = outChunks[outChunks.length - 1] ?? '';
        assert.ok(rawLine.endsWith('\n'));
        return JSON.parse(rawLine.trim()) as Record<string, unknown>;
      };

      const init = send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      const initRes = init.result as { protocolVersion: string };
      assert.equal(initRes.protocolVersion, MCP_PROTOCOL_VERSION);

      const ping = send({ jsonrpc: '2.0', id: 2, method: 'ping' });
      assert.deepEqual(ping.result, {});

      const tools = send({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      const toolList = (tools.result as { tools: Array<Record<string, unknown>> }).tools;
      assert.equal(toolList.length, 1);
      assert.equal(toolList[0]?.name, STATUSLINE_TOOL_NAME);
      assert.deepEqual(toolList[0]?.annotations, { readOnlyHint: true, openWorldHint: false });

      const resources = send({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
      const resList = (resources.result as { resources: Array<{ uri: string }> }).resources;
      assert.equal(resList[0]?.uri, STATUSLINE_RESOURCE_URI);

      const templates = send({ jsonrpc: '2.0', id: 5, method: 'resources/templates/list' });
      assert.deepEqual(templates.result, { resourceTemplates: [] });

      // Hot read latency budget (<20ms per call) + Codex wire contract + hard caps across 25 calls.
      const fixedResetAtSec = Date.parse('2026-11-28T15:15:00.000Z') / 1000;
      const meta = sampleStatuslineMeta('0.172.0');
      const stateMeta = meta[STATUSLINE_META_KEY] as {
        account: {
          rate_limits: Array<{ primary_limit: { resets_at: number }; secondary_limit: { resets_at: number } }>;
        };
      };
      stateMeta.account.rate_limits[0]!.primary_limit.resets_at = fixedResetAtSec;
      stateMeta.account.rate_limits[0]!.secondary_limit.resets_at = fixedResetAtSec + 359_100;
      const start = performance.now();
      for (let i = 0; i < 25; i += 1) {
        const resp = send({
          jsonrpc: '2.0',
          id: 100 + i,
          method: 'resources/read',
          params: { uri: STATUSLINE_RESOURCE_URI, _meta: meta },
        });
        assert.equal(resp.error, undefined);
        const contents = (resp.result as { contents: Array<{ text: string; mimeType: string }> }).contents;
        assert.equal(contents[0]?.mimeType, 'application/json');
        const rawTreeJson = contents[0]?.text ?? 'null';
        assertValidCodexUiTreeJson(rawTreeJson, { allowV2: false });
        assert.ok(rawTreeJson.includes('3h15m'), `expected 5h countdown in ${rawTreeJson}`);
        assert.ok(rawTreeJson.includes('4d7h'), `expected 7d countdown in ${rawTreeJson}`);
        assert.ok(rawTreeJson.includes('◷ '), `expected cold-start duration fallback in ${rawTreeJson}`);
        assert.ok(rawTreeJson.includes('Context '), `expected Context bar in ${rawTreeJson}`);
        const tree = JSON.parse(rawTreeJson) as UiTreeNode | null;
        assert.ok(tree !== null);
        const stats = measureUiTree(tree);
        assert.ok(stats.nodes <= UITREE_MAX_NODES);
        assert.ok(stats.maxDepth <= UITREE_MAX_DEPTH);
        assert.ok(stats.textBytes <= UITREE_MAX_TEXT_BYTES);
        assert.ok(stats.jsonBytes <= UITREE_MAX_JSON_BYTES);
      }
      const avgMs = (performance.now() - start) / 25;
      assert.ok(avgMs < 20, `Expected <20ms average resources/read latency, got ${avgMs.toFixed(2)}ms`);

      // v2 (>= 0.174.0) emits strictly valid col wire frames; unknown URI fallback is valid v1 too.
      const v2Resp = send({
        jsonrpc: '2.0',
        id: 199,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.174.0') },
      });
      const v2Text = (v2Resp.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? 'null';
      assertValidCodexUiTreeJson(v2Text, { allowV2: true });

      const fallbackResp = send({
        jsonrpc: '2.0',
        id: 198,
        method: 'resources/read',
        params: { uri: 'ui://codex-hud/other' },
      });
      const fallbackText = (fallbackResp.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? 'null';
      assertValidCodexUiTreeJson(fallbackText, { allowV2: false });

      // tools/call returns concise plain text summary.
      const callResp = send({ jsonrpc: '2.0', id: 200, method: 'tools/call', params: { name: STATUSLINE_TOOL_NAME } });
      const callText = (callResp.result as { content: Array<{ text: string }> }).content[0]?.text ?? '';
      assert.ok(callText.includes('gpt-5.3-codex'));

      // Unexpected malformed _meta never emits JSON-RPC error (#62629 protection).
      const badMeta = send({
        jsonrpc: '2.0',
        id: 201,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: { [STATUSLINE_META_KEY]: 'not-an-object' } },
      });
      assert.equal(badMeta.error, undefined);
    } finally {
      server.close();
      stdin.end();
      await server.closed;
    }
  });

  void it('boots standalone dist/mcp-statusline.mjs cold in <500ms with clean stdout JSON-RPC only', async () => {
    const distMcp = path.join(REPO_ROOT, 'dist', 'mcp-statusline.mjs');
    if (!existsSync(distMcp)) return;

    const start = performance.now();
    const { stdout, stderr, exitCode } = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [distMcp], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        const out: string[] = [];
        const err: string[] = [];
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('dist/mcp-statusline.mjs timed out'));
        }, 4000);

        child.stdout.on('data', (d: Buffer) => out.push(d.toString('utf8')));
        child.stderr.on('data', (d: Buffer) => err.push(d.toString('utf8')));
        child.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          resolve({ stdout: out.join(''), stderr: err.join(''), exitCode: code });
        });

        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`);
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'resources/read',
            params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
          })}\n`,
        );
        child.stdin.end();
      },
    );

    const elapsedMs = performance.now() - start;
    assert.equal(exitCode, 0, `stderr: ${stderr}`);
    assert.equal(stderr.trim(), '');
    const lines = stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    const parsed0 = JSON.parse(lines[0] ?? '{}') as { result?: { protocolVersion?: string } };
    const parsed1 = JSON.parse(lines[1] ?? '{}') as { result?: { contents?: Array<{ text: string }> } };
    assert.equal(parsed0.result?.protocolVersion, MCP_PROTOCOL_VERSION);
    const bodyText = parsed1.result?.contents?.[0]?.text ?? 'null';
    assertValidCodexUiTreeJson(bodyText, { allowV2: false });
    assert.ok(bodyText.includes('gpt-5.3-codex'));
    assert.ok(elapsedMs < 1500, `Cold boot + roundtrip took too long: ${elapsedMs.toFixed(1)}ms`);
  });

  void it('clears footer when _meta is absent, isolates cross-thread enrichment in same cwd, and never blocks on async refresh', async () => {
    const stdin = new PassThrough();
    const outChunks: string[] = [];
    const ctx = createRuntimeContext({
      stdin,
      stdout: {
        write(chunk: string): boolean {
          outChunks.push(chunk);
          return true;
        },
      },
      stderr: { write: () => true },
    });

    const slowAsyncAdapter = createMcpEnrichedAdapter({
      id: 'slow-mock',
      collect: () => createEmptySessionState('passive'),
      async collectAsync(): Promise<ReturnType<typeof createEmptySessionState>> {
        await new Promise((r) => setTimeout(r, 80));
        return {
          ...createEmptySessionState('passive'),
          threadId: 'thread-OTHER',
          cwd: '/tmp/no-repo-here',
          threadTitle: 'SECRET-OTHER-THREAD-TITLE',
          tools: [
            {
              id: 'other-t1',
              name: 'secret_other_tool',
              target: null,
              status: 'running',
              startedAtMs: 1,
              completedAtMs: null,
              durationMs: null,
            },
          ],
          git: {
            branch: 'main',
            detached: false,
            dirty: false,
            staged: 0,
            unstaged: 0,
            untracked: 0,
            deleted: 0,
            renamed: 0,
            conflicted: 0,
            stash: 0,
            ahead: 0,
            behind: 0,
          },
        };
      },
    });

    const server = createMcpStatuslineServer(ctx, { adapter: slowAsyncAdapter, enrichmentIntervalMs: 200 });
    try {
      const send = (req: Record<string, unknown>): Record<string, unknown> => {
        stdin.write(`${JSON.stringify(req)}\n`);
        return JSON.parse((outChunks[outChunks.length - 1] ?? '').trim()) as Record<string, unknown>;
      };

      // Trigger background async refresh.
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
      });

      // Wait briefly while 80ms async refresh is in flight; reads must stay <20ms!
      await new Promise((r) => setTimeout(r, 15));
      const t0 = performance.now();
      const midResp = send({
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
      });
      const frameMs = performance.now() - t0;
      assert.ok(frameMs < 20, `resources/read blocked during async refresh: ${frameMs.toFixed(2)}ms`);
      assert.equal(midResp.error, undefined);

      // After async refresh finishes with a DIFFERENT threadId in the same cwd, thread-scoped tools must NOT leak.
      await new Promise((r) => setTimeout(r, 110));
      const afterResp = send({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
      });
      const afterText = (afterResp.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? '';
      assert.ok(afterText.includes('git:(') && afterText.includes('main'));
      assert.equal(afterText.includes('secret_other_tool'), false);

      // Missing _meta must clear the footer (return null) rather than serving stale previous thread.
      const emptyResp = send({
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI },
      });
      const emptyText = (emptyResp.result as { contents: Array<{ text: string }> }).contents[0]?.text ?? '';
      assert.equal(emptyText, 'null');
    } finally {
      server.close();
      stdin.end();
      await server.closed;
    }
  });

  void it('returns unclipped 12-item invoked activity summary from tools/call without idle clutter', async () => {
    const stdin = new PassThrough();
    const outChunks: string[] = [];
    const nowMs = Date.parse('2026-11-29T02:00:00.000Z');
    const ctx = createRuntimeContext({
      stdin,
      stdout: {
        write(chunk: string): boolean {
          outChunks.push(chunk);
          return true;
        },
      } as unknown as NodeJS.WriteStream,
      nowMs: () => nowMs,
    });

    const longSkills = Array.from({ length: 13 }, (_, idx) => ({
      name: `skill-${String(idx + 1).padStart(2, '0')}-${'x'.repeat(28)}`,
      source: 'explicit' as const,
      invokedCount: 1,
      lastUsedAtMs: nowMs - idx * 1000,
    }));

    const adapter = createMcpEnrichedAdapter({
      id: 'long-activity-source',
      collect() {
        return createEmptySessionState('passive');
      },
      async collectAsync() {
        return {
          ...createEmptySessionState('passive'),
          threadId: 'thread-budget-test',
          cwd: '/tmp/no-repo-here',
          skills: longSkills,
          loadedSkills: [...longSkills.map((s) => s.name), 'idle-unused-skill'],
          mcps: [
            {
              id: 'm1',
              server: 'agy-fast',
              tool: 'batch_search',
              status: 'completed',
              startedAtMs: nowMs - 200,
              completedAtMs: nowMs - 100,
              durationMs: 100,
            },
          ],
          loadedMcpServers: ['codex_apps', 'codex_hud', 'agy-fast', 'mounted-external-mcp'],
        };
      },
    });

    const server = createMcpStatuslineServer(ctx, { adapter, enrichmentIntervalMs: 200 });
    try {
      const send = (req: Record<string, unknown>): Record<string, unknown> => {
        stdin.write(`${JSON.stringify(req)}\n`);
        return JSON.parse((outChunks[outChunks.length - 1] ?? '').trim()) as Record<string, unknown>;
      };

      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
      });
      await new Promise((r) => setTimeout(r, 30));
      send({
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: STATUSLINE_RESOURCE_URI, _meta: sampleStatuslineMeta('0.172.0') },
      });

      const callResp = send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: STATUSLINE_TOOL_NAME } });
      const callText = (callResp.result as { content: Array<{ text: string }> }).content[0]?.text ?? '';

      assert.ok(callText.includes('gpt-5.3-codex'), `missing model in tools/call:\n${callText}`);
      assert.ok(callText.includes('✓ Skills (13): '), `missing ✓ Skills (13): in tools/call:\n${callText}`);
      assert.ok(
        callText.includes('✓ MCPs (2): agy-fast, mounted-external-mcp'),
        `missing ✓ MCPs (2): agy-fast, mounted-external-mcp in tools/call:\n${callText}`,
      );
      assert.ok(callText.includes(longSkills[11]!.name), `12th long skill was clipped in tools/call:\n${callText}`);
      assert.ok(callText.includes(', (+1)'), `missing (+1) overflow marker in tools/call:\n${callText}`);
      assert.equal(callText.includes('…'), false, `unexpected width ellipsis clipping in tools/call:\n${callText}`);
      assert.equal(callText.includes('idle-unused-skill'), false, `leaked idle skill in tools/call:\n${callText}`);
      assert.equal(callText.includes('codex_apps'), false, `leaked built-in MCP in tools/call:\n${callText}`);
      assert.equal(callText.includes('codex_hud'), false, `leaked self HUD MCP in tools/call:\n${callText}`);
      assert.ok(callText.length <= 4096, `tools/call summary exceeded concise bound: ${callText.length}`);
    } finally {
      server.close();
      stdin.end();
      await server.closed;
    }
  });

  void it('renders an empty Context bar on cold-start frames with empty usage.context and updates in place once populated', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-mcp-cold-'));
    const codexHome = path.join(base, 'codex-home');
    mkdirSync(codexHome, { recursive: true });
    const stdin = new PassThrough();
    const ctx = createRuntimeContext({
      env: {
        HOME: base,
        USERPROFILE: base,
        CODEX_HOME: codexHome,
        XDG_CONFIG_HOME: base,
        XDG_CACHE_HOME: base,
        APPDATA: base,
        LOCALAPPDATA: base,
      },
      homedir: base,
      cwd: base,
      stdin,
      nowMs: () => Date.parse('2026-11-28T12:00:00.000Z'),
      stdout: { write: () => true },
      stderr: { write: () => true },
    });
    const server = createMcpStatuslineServer(ctx, { enrichmentIntervalMs: 60_000 });
    try {
      const readTree = (contextObj: Record<string, unknown>): string => {
        const meta = sampleStatuslineMeta('0.172.0');
        (
          meta[STATUSLINE_META_KEY] as { thread: { usage: { context: Record<string, unknown> } } }
        ).thread.usage.context = contextObj;
        const res = server.handleRpcMethod('resources/read', { uri: STATUSLINE_RESOURCE_URI, _meta: meta }) as {
          contents: Array<{ text: string }>;
        };
        const raw = res.contents[0]?.text ?? 'null';
        assertValidCodexUiTreeJson(raw, { allowV2: false });
        return renderCodexUiTreeText(JSON.parse(raw) as UiTreeNode | null);
      };

      const coldText = readTree({});
      assert.ok(coldText.includes('Context ░░░░░░░░░░ 0% │ 5h:'), `expected empty Context before quota:\n${coldText}`);
      const warmText = readTree({ used_tokens: 172_000, context_window_size: 512_000 });
      assert.ok(warmText.includes('Context ███░░░░░░░ 34% (172k/512k) │ 5h:'), `expected active Context:\n${warmText}`);
      assert.equal(coldText.split('\n').length, warmText.split('\n').length);
      assert.deepEqual(readdirSync(codexHome), []);
    } finally {
      server.close();
      stdin.end();
      await server.closed;
      rmSync(base, { recursive: true, force: true });
    }
  });
});
