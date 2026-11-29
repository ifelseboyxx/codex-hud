import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { type Dirent, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCli } from '../src/cli-entry.ts';
import { readHudConfigLenient } from '../src/collectors/config-store.ts';
import { createRuntimeContext } from '../src/platform/runtime-context.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CANARY = 'sk-CANARY-9999-DO-NOT-LEAK';

function readAllFilesInDir(dir: string): string {
  const parts: string[] = [];
  const walk = (cur: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(cur, String(entry.name));
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) parts.push(readFileSync(abs, 'utf8'));
    }
  };
  walk(dir);
  return parts.join('\n');
}

function hashDirState(dir: string): string {
  const h = createHash('sha256');
  const walk = (cur: string): void => {
    for (const entry of readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = path.join(cur, entry.name);
      h.update(path.relative(dir, abs));
      h.update('\0');
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) h.update(readFileSync(abs));
    }
  };
  walk(dir);
  return h.digest('hex');
}

void describe('security: T-03 privacy projection across rollout, hook-ingest, caches, and snapshots', () => {
  void it('extracts valid telemetry while preventing canary secrets from leaking into caches, snapshots, or outputs', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-priv-'));
    try {
      const codexHome = path.join(base, 'codex-home');
      const xdgConfig = path.join(base, 'xdg-config');
      const xdgCache = path.join(base, 'xdg-cache');
      const wsDir = path.join(base, 'workspace');
      const dayDir = path.join(codexHome, 'sessions', '2026', '11', '28');
      mkdirSync(dayDir, { recursive: true });
      mkdirSync(wsDir, { recursive: true });

      const rollout = path.join(dayDir, 'rollout-2026-11-28T11-00-00-priv1.jsonl');
      const rolloutLines = [
        JSON.stringify({
          timestamp: '2026-11-28T11:00:00.000Z',
          type: 'session_meta',
          payload: { id: 'priv1', cwd: wsDir },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:01.000Z',
          type: 'turn_context',
          payload: { model: 'gpt-5.3-codex', effort: 'high' },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:02.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            item: {
              type: 'UserMessage',
              content: [
                { type: 'text', text: `Use key ${CANARY}` },
                { type: 'skill', name: 'tdd' },
              ],
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:03.000Z',
          type: 'response_item',
          payload: { type: 'custom_tool_call', call_id: 'call-secret', name: 'exec', input: `export TOKEN=${CANARY}` },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:04.000Z',
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            started_at_ms: 1000,
            completed_at_ms: 1500,
            item: {
              type: 'CommandExecution',
              id: 'cmd-1',
              command: `echo ${CANARY}`,
              status: 'completed',
              parsed_cmd: [{ type: 'exec' }],
            },
          },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:05.000Z',
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: 'call-secret', output: `stdout=${CANARY}` },
        }),
        JSON.stringify({
          timestamp: '2026-11-28T11:00:06.000Z',
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              model_context_window: 475_000,
              last_token_usage: {
                input_tokens: 95_000,
                cached_input_tokens: 90_000,
                output_tokens: 200,
                total_tokens: 95_200,
              },
            },
            rate_limits: {
              limit_id: 'codex',
              primary: { used_percent: 15, window_minutes: 300, resets_at: 1800000000 },
              secondary: null,
            },
          },
        }),
      ];
      writeFileSync(rollout, `${rolloutLines.join('\n')}\n`, 'utf8');

      const codexBefore = hashDirState(codexHome);
      const baseEnv = {
        HOME: base,
        USERPROFILE: base,
        CODEX_HOME: codexHome,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_CACHE_HOME: xdgCache,
        APPDATA: xdgConfig,
        LOCALAPPDATA: xdgCache,
      };

      // 1. Run hook-ingest with canary in tool_input / tool_response / prompt / last_assistant_message.
      const hookIn = new PassThrough();
      let hookStdout = '';
      let hookStderr = '';
      const hookCtx = createRuntimeContext({
        env: baseEnv,
        homedir: base,
        cwd: wsDir,
        stdin: hookIn,
        stdout: { write: (s) => ((hookStdout += s), true) },
        stderr: { write: (s) => ((hookStderr += s), true) },
        nowMs: () => Date.parse('2026-11-28T11:00:10.000Z'),
      });
      const hookPromise = runCli(['hook-ingest'], hookCtx);
      hookIn.end(
        JSON.stringify({
          session_id: 'priv1',
          hook_event_name: 'PermissionRequest',
          cwd: wsDir,
          model: 'gpt-5.3-codex',
          tool_name: 'exec',
          prompt: `secret ${CANARY}`,
          tool_input: { command: `curl -H ${CANARY}` },
          tool_response: `leak ${CANARY}`,
          last_assistant_message: `reply ${CANARY}`,
        }),
      );
      const hookCode = await hookPromise;
      assert.equal(hookCode, 0);
      assert.equal(hookStdout, '');
      assert.equal(hookStderr, '');

      // 2. Render bar, tmux, and write 0o600 markdown snapshot.
      const runOut = async (args: string[]): Promise<string> => {
        let out = '';
        let err = '';
        const ctx = createRuntimeContext({
          env: baseEnv,
          homedir: base,
          cwd: wsDir,
          stdout: { write: (s) => ((out += s), true) },
          stderr: { write: (s) => ((err += s), true) },
          nowMs: () => Date.parse('2026-11-28T11:00:15.000Z'),
        });
        const code = await runCli(args, ctx);
        assert.equal(code, 0, `stderr for ${args.join(' ')}: ${err}`);
        assert.equal(err, '');
        return out;
      };

      const barOut = await runOut(['bar', '--preset', 'full', '--no-color']);
      const tmuxOut = await runOut(['tmux', '--preset', 'full', '--no-color']);
      const mdOut = await runOut(['snapshot', '--markdown', '--write', '--no-color']);

      // Positive control: metrics and approval badge extracted accurately.
      assert.ok(barOut.includes('gpt-5.3-codex'));
      assert.ok(barOut.includes('! Approval (exec)'));
      assert.ok(barOut.includes('5h: 85%'));
      assert.ok(mdOut.includes('$tdd') || mdOut.includes('`tdd`'));

      // Interrupt hook clears pending approval so badge never sticks.
      const intIn = new PassThrough();
      const intPromise = runCli(
        ['hook-ingest'],
        createRuntimeContext({
          env: baseEnv,
          homedir: base,
          cwd: wsDir,
          stdin: intIn,
          stdout: { write: () => true },
          stderr: { write: () => true },
          nowMs: () => Date.parse('2026-11-28T11:00:20.000Z'),
        }),
      );
      intIn.end(JSON.stringify({ session_id: 'priv1', hook_event_name: 'Interrupt' }));
      assert.equal(await intPromise, 0);
      const afterInterrupt = await runOut(['bar', '--preset', 'full', '--no-color']);
      assert.equal(afterInterrupt.includes('! Approval'), false);

      // Negative control: canary secret NEVER appears in any output or Hud Home cache/snapshot file.
      const allHudFiles = readAllFilesInDir(xdgCache) + '\n' + readAllFilesInDir(xdgConfig);
      for (const [label, text] of [
        ['bar stdout', barOut],
        ['tmux stdout', tmuxOut],
        ['markdown stdout', mdOut],
        ['hud cache & config files', allHudFiles],
      ] as const) {
        assert.equal(text.includes(CANARY), false, `Canary leaked into ${label}!`);
      }

      // Codex Home remained strictly untouched throughout.
      assert.equal(hashDirState(codexHome), codexBefore);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  void it('exits 0 promptly on open-pipe hook-ingest timeout and preserves sparse default presets on configure --set', async () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-hook-timeout-'));
    try {
      const codexHome = path.join(base, 'codex-home');
      const xdgConfig = path.join(base, 'xdg-config');
      const xdgCache = path.join(base, 'xdg-cache');
      mkdirSync(codexHome, { recursive: true });

      // 1. Open-pipe child process running hook-ingest must exit 0 promptly without hanging on stdin.
      const cliEntry = path.join(REPO_ROOT, 'src', 'cli-entry.ts');
      const t0 = performance.now();
      const childRes = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(process.execPath, [cliEntry, 'hook-ingest'], {
          env: {
            ...process.env,
            CODEX_HOME: codexHome,
            XDG_CONFIG_HOME: xdgConfig,
            XDG_CACHE_HOME: xdgCache,
          },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        let out = '';
        let err = '';
        const guard = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error('hook-ingest hung on open stdin pipe'));
        }, 3000);
        child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
        child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
        child.on('error', (e) => {
          clearTimeout(guard);
          reject(e);
        });
        child.on('close', (code) => {
          clearTimeout(guard);
          resolve({ code, stdout: out, stderr: err });
        });
        // Intentionally leave child.stdin open without EOF!
      });
      const elapsed = performance.now() - t0;
      assert.equal(childRes.code, 0, `stderr: ${childRes.stderr}`);
      assert.equal(childRes.stdout, '');
      assert.ok(elapsed < 2500, `hook-ingest took too long to exit on open pipe: ${elapsed.toFixed(1)}ms`);

      // 2. Sparse configure --set costCurrency=cny preserves entry-specific defaultPreset ('supplement' vs 'full').
      const ctx = createRuntimeContext({
        env: {
          HOME: base,
          USERPROFILE: base,
          CODEX_HOME: codexHome,
          XDG_CONFIG_HOME: xdgConfig,
          XDG_CACHE_HOME: xdgCache,
          APPDATA: xdgConfig,
          LOCALAPPDATA: xdgCache,
        },
        homedir: base,
        cwd: base,
        stdout: { write: () => true },
        stderr: { write: () => true },
      });
      const code = await runCli(['configure', '--set', 'costCurrency=cny'], ctx);
      assert.equal(code, 0);
      const barCfg = readHudConfigLenient(ctx, { defaultPreset: 'supplement' }).config;
      const mcpCfg = readHudConfigLenient(ctx, { defaultPreset: 'full' }).config;
      assert.equal(barCfg.preset, 'supplement');
      assert.equal(barCfg.costCurrency, 'cny');
      assert.equal(mcpCfg.preset, 'full');
      assert.equal(mcpCfg.costCurrency, 'cny');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
