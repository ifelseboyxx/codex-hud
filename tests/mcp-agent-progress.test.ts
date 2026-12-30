import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { describe, it } from 'node:test';

import { STATUSLINE_META_KEY } from '../src/mcp/state-codec.ts';
import { createMcpStatuslineServer, STATUSLINE_RESOURCE_URI } from '../src/mcp/statusline-server.ts';
import type { UiTreeNode } from '../src/render/surfaces/mcp-uitree.ts';
import {
  type AgentProgressSandbox,
  exitedPid,
  finishedJob,
  NOW_SEC,
  runningJob,
  withAgentProgressSandbox,
} from './lib/agent-progress-fixture.ts';
import { assertValidCodexUiTreeJson, renderCodexUiTreeText } from './lib/codex-uitree-validator.ts';

const REFRESH_WAIT_MS = 5000;

interface Footer {
  /** Polls as Codex does, `atSec` seconds after the fixture's now, and returns the raw UiTree JSON. */
  readonly poll: (atSec?: number) => string;
  readonly rows: (atSec?: number) => string[];
  /** Switches the footer to another thread, or to a host that names none. */
  readonly switchThread: (threadId: string | undefined) => void;
  /** Polls until the background refresh has loaded what `isReady` waits for. */
  readonly settle: (isReady: (rows: string[]) => boolean) => Promise<void>;
}

async function withFooter(
  box: AgentProgressSandbox,
  cliVersion: string,
  body: (footer: Footer) => Promise<void>,
): Promise<void> {
  let nowMs = NOW_SEC * 1000;
  const ctx = box.createContext({ stdout: { write: () => true }, nowMs: () => nowMs });
  const server = createMcpStatuslineServer(ctx, { enrichmentIntervalMs: 200 });
  let threadId: string | undefined = 'thread-agent-progress';
  const buildMeta = (): Record<string, unknown> => ({
    [STATUSLINE_META_KEY]: {
      app: { cli_version: cliVersion },
      account: {},
      thread: {
        id: threadId,
        model: { display_name: 'gpt-5.3-codex' },
        workspace: { cwd: box.project },
        usage: { context: { used_tokens: 95_000, context_window_size: 475_000 } },
      },
    },
  });
  const switchThread = (next: string | undefined): void => {
    threadId = next;
  };
  const poll = (atSec = 0): string => {
    nowMs = (NOW_SEC + atSec) * 1000;
    const res = server.handleRpcMethod('resources/read', { uri: STATUSLINE_RESOURCE_URI, _meta: buildMeta() }) as {
      contents: Array<{ text: string }>;
    };
    const raw = res.contents[0]?.text ?? 'null';
    assertValidCodexUiTreeJson(raw, { allowV2: cliVersion !== '0.172.0' });
    return raw;
  };
  const rows = (atSec = 0): string[] => renderCodexUiTreeText(JSON.parse(poll(atSec)) as UiTreeNode | null).split('\n');
  const settle = async (isReady: (current: string[]) => boolean): Promise<void> => {
    const deadline = performance.now() + REFRESH_WAIT_MS;
    while (!isReady(rows())) {
      assert.ok(performance.now() < deadline, `background refresh never settled:\n${rows().join('\n')}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    await body({ poll, rows, switchThread, settle });
  } finally {
    server.close();
    await server.closed;
  }
}

void describe('Agent Progress v1 rows in the native Codex footer', () => {
  for (const cliVersion of ['0.172.0', '0.174.0']) {
    void it(`names every job on the one row left by identity and usage on codex-cli ${cliVersion}`, async () => {
      await withAgentProgressSandbox(async (box) => {
        box.writeRun([
          runningJob('Gemini', 222, 4),
          runningJob('Kimi', 130, 95),
          finishedJob('Codex', 'success', 65, 10),
          finishedJob('Grok', 'failed', 12, 20, 'quota exhausted'),
        ]);
        await withFooter(box, cliVersion, async (footer) => {
          await footer.settle((rows) => rows.length > 2);
          const rows = footer.rows();
          assert.equal(rows.length, 3);
          assert.match(rows[0] ?? '', /gpt-5\.3-codex/);
          assert.match(rows[1] ?? '', /^Context /);
          assert.deepEqual(rows.slice(2), [
            '◐ Gemini 03:42 · 4s ago │ ◌ Kimi 02:10 · quiet 1m35s │ ✓ Codex 01:05 · done │ +1 more',
          ]);
        });
      });
    });
  }

  void it('advances elapsed time and silence on every poll without waiting for a refresh', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4)]);
      await withFooter(box, '0.174.0', async (footer) => {
        await footer.settle((rows) => rows.length > 2);
        // These polls share one event-loop turn, so no background refresh can run between them.
        const jobRows = [1, 2, 86].map((atSec) => footer.rows(atSec)[2]);
        assert.deepEqual(jobRows, [
          '◐ Gemini Gemini task 03:43 · run pnpm test · 17 steps · 5s ago',
          '◐ Gemini Gemini task 03:44 · run pnpm test · 17 steps · 6s ago',
          '◌ Gemini Gemini task 05:08 · run pnpm test · 17 steps · quiet 1m30s',
        ]);
      });
    });
  });

  void it('follows the thread the host shows', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-elsewhere', [], `${box.project}-other`);
      box.writeRun([runningJob('First', 60, 5)], { session_id: 't-1' });
      box.writeRun([runningJob('Second', 60, 6)], { session_id: 't-2' });
      await withFooter(box, '0.174.0', async (footer) => {
        const jobRow = async (next: string | undefined): Promise<string> => {
          footer.switchThread(next);
          await footer.settle((rows) => rows.length > 2);
          return footer.rows().slice(2).join('\n');
        };
        assert.match(await jobRow('t-1'), /^◐ First [^│]*$/);
        assert.match(await jobRow('t-2'), /^◐ Second [^│]*$/);
        assert.match(await jobRow('t-1'), /^◐ First [^│]*$/);
        assert.match(await jobRow(undefined), /^◐ First .* │ ◐ Second /);
      });
    });
  });

  void it('returns byte-identical trees when no job matches', async () => {
    let withoutFiles = '';
    await withAgentProgressSandbox(async (box) => {
      await withFooter(box, '0.174.0', async (footer) => {
        footer.poll();
        await new Promise((resolve) => setTimeout(resolve, 100));
        withoutFiles = footer.poll();
      });
    });
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Elsewhere', 60, 5)], { cwd: `${box.project}-other` });
      box.writeRun([finishedJob('Old', 'success', 60, 100)], { closed_at: NOW_SEC - 100 });
      box.writeRun([runningJob('Dead', 2000, 1000)], { pid: exitedPid() });
      const matching = box.writeRun([runningJob('Gemini', 60, 5)]);
      await withFooter(box, '0.174.0', async (footer) => {
        const pollUntil = async (hasJob: boolean, fromSec: number): Promise<number> => {
          const deadline = performance.now() + REFRESH_WAIT_MS;
          for (let atSec = fromSec; ; atSec += 1) {
            if (footer.poll(atSec).includes('Gemini') === hasJob) return atSec;
            assert.ok(performance.now() < deadline, `matching job never ${hasJob ? 'appeared' : 'left'}`);
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
        };
        // Waiting for a matching job proves that a refresh has read the directory, so the rest was seen and dropped.
        const seenAt = await pollUntil(true, 0);
        rmSync(matching);
        await pollUntil(false, seenAt + 1);
        assert.equal(footer.poll(), withoutFiles);
      });
    });
  });

  void it('keeps the tree decodable when a title holds a lone surrogate', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 60, 5, { title: 'broken \ud800 title' })]);
      await withFooter(box, '0.174.0', async (footer) => {
        await footer.settle((rows) => rows.length > 2);
        const raw = footer.poll();
        assert.match(raw, /broken \ufffd title/);
        assert.doesNotMatch(raw, /\\ud[89a-f]/i);
      });
    });
  });
});
