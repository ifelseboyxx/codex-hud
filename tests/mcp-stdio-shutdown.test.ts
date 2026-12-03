import assert from 'node:assert/strict';
import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createEmptySessionState } from '../src/domain/session-state.ts';
import { createMcpEnrichedAdapter } from '../src/mcp/enriched-adapter.ts';
import { STATUSLINE_META_KEY } from '../src/mcp/state-codec.ts';
import { createMcpStatuslineServer, STATUSLINE_RESOURCE_URI } from '../src/mcp/statusline-server.ts';
import { createRuntimeContext } from '../src/platform/runtime-context.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MCP_ENTRY = path.join(REPO_ROOT, 'src', 'mcp-entry.ts');
const CLI_ENTRY = path.join(REPO_ROOT, 'src', 'cli-entry.ts');
const SUBPROCESS_EXIT_TIMEOUT_MS = 5_000;
const PING_RESPONSE_TIMEOUT_MS = 4_000;
const BACKPRESSURE_BURST_REQUESTS = 500;

interface SpawnedMcpHarness {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly codexHome: string;
  readonly getStderr: () => string;
  readonly cleanup: () => void;
}

function spawnIsolatedMcp(args: readonly string[], prefix: string): SpawnedMcpHarness {
  const base = mkdtempSync(path.join(os.tmpdir(), prefix));
  const codexHome = path.join(base, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  const child = spawn(process.execPath, [...args], {
    cwd: base,
    env: {
      PATH: process.env.PATH,
      HOME: base,
      USERPROFILE: base,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: path.join(base, 'config'),
      XDG_CACHE_HOME: path.join(base, 'cache'),
      APPDATA: path.join(base, 'config'),
      LOCALAPPDATA: path.join(base, 'cache'),
      NODE_NO_WARNINGS: '1',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  return {
    child,
    codexHome,
    getStderr: () => stderr,
    cleanup: () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      rmSync(base, { recursive: true, force: true });
    },
  };
}

async function assertPingResponds(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
  timeoutMs: number,
): Promise<void> {
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  const [firstChunk] = (await once(child.stdout, 'data', { signal: AbortSignal.timeout(timeoutMs) })) as [Buffer];
  assert.deepEqual(JSON.parse(firstChunk.toString('utf8').trim()), { jsonrpc: '2.0', id: 1, result: {} });
}

async function waitForExit(
  child: ChildProcessByStdio<Writable, Readable, Readable>,
  timeoutMs: number,
): Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null } | 'timeout'> {
  const exited = once(child, 'exit').then(([code, signal]) => ({
    code: code as number | null,
    signal: signal as NodeJS.Signals | null,
  }));
  const timer = new Promise<'timeout'>((resolve) => {
    setTimeout(() => resolve('timeout'), timeoutMs).unref();
  });
  return await Promise.race([exited, timer]);
}

async function assertSigtermExitsCleanly(args: readonly string[], prefix: string, label: string): Promise<void> {
  const harness = spawnIsolatedMcp(args, prefix);
  try {
    await assertPingResponds(harness.child, PING_RESPONSE_TIMEOUT_MS);
    harness.child.kill('SIGTERM');
    const outcome = await waitForExit(harness.child, SUBPROCESS_EXIT_TIMEOUT_MS);
    assert.notEqual(outcome, 'timeout', `${label} must exit after SIGTERM even while stdin stays open`);
    assert.deepEqual(outcome, { code: 0, signal: null });
    assert.equal(harness.getStderr(), '');
    assert.deepEqual(readdirSync(harness.codexHome), []);
  } finally {
    harness.cleanup();
  }
}

void describe('MCP stdio server shutdown contract', () => {
  void it(
    'exits cleanly on SIGTERM from mcp-entry while the host holds stdin open',
    { skip: process.platform === 'win32' },
    async () => {
      await assertSigtermExitsCleanly([MCP_ENTRY], 'codex-hud-mcp-sigterm-', 'mcp-entry');
    },
  );

  void it(
    'exits cleanly on SIGTERM from cli-entry mcp-statusline while the host holds stdin open',
    { skip: process.platform === 'win32' },
    async () => {
      await assertSigtermExitsCleanly(
        [CLI_ENTRY, 'mcp-statusline'],
        'codex-hud-cli-mcp-sigterm-',
        'cli mcp-statusline',
      );
    },
  );

  void it(
    'exits promptly on SIGTERM even when the host stops reading a backpressured stdout pipe',
    { skip: process.platform === 'win32' },
    async () => {
      const harness = spawnIsolatedMcp([MCP_ENTRY], 'codex-hud-mcp-backpressure-');
      try {
        await assertPingResponds(harness.child, PING_RESPONSE_TIMEOUT_MS);
        // Stop draining stdout and flood large tools/list frames until the OS pipe buffer fills.
        harness.child.stdout.pause();
        const burst = Array.from(
          { length: BACKPRESSURE_BURST_REQUESTS },
          (_, idx) => `{"jsonrpc":"2.0","id":${idx + 10},"method":"tools/list"}`,
        ).join('\n');
        harness.child.stdin.write(`${burst}\n`);
        await new Promise((resolve) => setTimeout(resolve, 120));

        harness.child.kill('SIGTERM');
        const outcome = await waitForExit(harness.child, SUBPROCESS_EXIT_TIMEOUT_MS);
        assert.notEqual(outcome, 'timeout', 'mcp-entry must exit after SIGTERM even with backpressured stdout');
        assert.deepEqual(outcome, { code: 0, signal: null });
        assert.equal(harness.getStderr(), '');
        assert.deepEqual(readdirSync(harness.codexHome), []);
      } finally {
        harness.cleanup();
      }
    },
  );

  void it('exits cleanly without uncaught EPIPE when the host closes stdout before a write', async () => {
    const harness = spawnIsolatedMcp([MCP_ENTRY], 'codex-hud-mcp-epipe-');
    try {
      await assertPingResponds(harness.child, PING_RESPONSE_TIMEOUT_MS);
      harness.child.stdout.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      harness.child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
      const outcome = await waitForExit(harness.child, SUBPROCESS_EXIT_TIMEOUT_MS);
      assert.notEqual(outcome, 'timeout', 'mcp-entry must exit after stdout EPIPE');
      assert.deepEqual(outcome, { code: 0, signal: null });
      assert.equal(harness.getStderr(), '');
      assert.deepEqual(readdirSync(harness.codexHome), []);
    } finally {
      harness.cleanup();
    }
  });

  void it('aborts an in-flight background enrichment refresh when the MCP server closes', async () => {
    const stdin = new PassThrough();
    let observedSignal: AbortSignal | undefined;
    let resolveStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    const adapter = createMcpEnrichedAdapter({
      id: 'abort-check-source',
      collect: () => createEmptySessionState('passive'),
      async collectAsync(_ctx, options) {
        observedSignal = options?.signal;
        resolveStarted();
        await new Promise<void>((resolve) => {
          if (observedSignal?.aborted) {
            resolve();
            return;
          }
          const timer = setTimeout(resolve, 5_000);
          timer.unref();
          observedSignal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return createEmptySessionState('passive');
      },
    });

    const ctx = createRuntimeContext({
      stdin,
      stdout: { write: () => true },
      stderr: { write: () => true },
    });
    const server = createMcpStatuslineServer(ctx, { adapter, enrichmentIntervalMs: 200 });
    try {
      server.handleRpcMethod('resources/read', {
        uri: STATUSLINE_RESOURCE_URI,
        _meta: {
          [STATUSLINE_META_KEY]: {
            thread: { id: 'thread-abort', workspace: { cwd: '/tmp/no-repo' } },
          },
        },
      });
      await started;
      assert.ok(observedSignal !== undefined, 'collectAsync must receive an AbortSignal');
      assert.equal(observedSignal.aborted, false, 'signal must stay active before close()');

      server.close();
      await server.closed;
      assert.equal(observedSignal.aborted, true, 'close() must abort in-flight enrichment');
    } finally {
      server.close();
      stdin.end();
      await server.closed;
    }
  });
});
