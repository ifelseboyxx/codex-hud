import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { PRESET_IDS } from '../src/domain/schema.ts';
import { visibleLen } from '../src/render/ansi.ts';
import { exitedPid, finishedJob, NOW_SEC, runningJob, withAgentProgressSandbox } from './lib/agent-progress-fixture.ts';

const ESC = '\u001b';

function jobNames(rows: readonly string[]): Array<string | undefined> {
  return rows.map((row) => row.split(' ')[1]);
}

void describe('Agent Progress v1 job rows', () => {
  void it('shows elapsed time, current action, steps, and recency for a running job', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4, { title: 'Rewrite intro' })]);
      assert.deepEqual(await box.barJobRows(), ['◐ Gemini Rewrite intro 03:42 · run pnpm test · 17 steps · 4s ago']);
    });
  });

  void it('names each level of silence at its threshold', async () => {
    const levels: ReadonlyArray<readonly [number, string]> = [
      [2, '◐ Kimi Kimi task 10:00 · active'],
      [3, '◐ Kimi Kimi task 10:00 · 3s ago'],
      [89, '◐ Kimi Kimi task 10:00 · 1m29s ago'],
      [90, '◌ Kimi Kimi task 10:00 · quiet 1m30s'],
      [299, '◌ Kimi Kimi task 10:00 · quiet 4m59s'],
      [300, '! Kimi Kimi task 10:00 · no activity 5m00s'],
    ];
    for (const [silentSec, expected] of levels) {
      await withAgentProgressSandbox(async (box) => {
        box.writeRun([runningJob('Kimi', 600, silentSec, { action: null, steps: 0 })]);
        assert.deepEqual(await box.barJobRows(), [expected]);
      });
    }
  });

  void it('gives every other state its own words', async () => {
    const states: ReadonlyArray<readonly [ReturnType<typeof runningJob>, string]> = [
      [runningJob('Codex', 5, 5, { state: 'queued', action: null, steps: 0 }), '○ Codex Codex task 00:05 · queued'],
      [finishedJob('Codex', 'success', 65, 10), '✓ Codex Codex task 01:05 · done'],
      [finishedJob('Codex', 'failed', 12, 10, 'quota exhausted'), '✗ Codex Codex task 00:12 · failed: quota exhausted'],
      [finishedJob('Codex', 'timeout', 3723, 10), '✗ Codex Codex task 1:02:03 · timed out'],
      [finishedJob('Codex', 'timeout_partial', 600, 10), '✗ Codex Codex task 10:00 · timed out, partial result'],
      [finishedJob('Codex', 'cancelled', 30, 10, 'stale'), '– Codex Codex task 00:30 · cancelled'],
    ];
    for (const [job, expected] of states) {
      await withAgentProgressSandbox(async (box) => {
        box.writeRun([job]);
        assert.deepEqual(await box.barJobRows(), [expected]);
      });
    }
  });

  void it('keeps results for 30 seconds after the dispatcher closes the run', async () => {
    await withAgentProgressSandbox(async (box) => {
      const job = finishedJob('Gemini', 'success', 60, 45);
      const filePath = box.writeRun([job], { closed_at: NOW_SEC - 30 });
      assert.equal((await box.barJobRows()).length, 1);
      renameSync(filePath, `${filePath}.gone`);
      box.writeRun([job], { closed_at: NOW_SEC - 31 });
      assert.deepEqual(await box.barJobRows(), []);
    });
  });

  void it('marks jobs of an exited dispatcher as interrupted and hides them after 10 minutes', async () => {
    await withAgentProgressSandbox(async (box) => {
      const pid = exitedPid();
      const filePath = box.writeRun([runningJob('Kimi', 700, 600)], { pid });
      assert.deepEqual(await box.barJobRows(), ['✗ Kimi Kimi task 01:40 · interrupted']);
      renameSync(filePath, `${filePath}.gone`);
      box.writeRun([runningJob('Kimi', 700, 601)], { pid });
      assert.deepEqual(await box.barJobRows(), []);
    });
  });

  void it('hides runs that another client or another Codex thread dispatched', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-mine', ['t-child']);
      box.writeRun([runningJob('Mine', 60, 1)], { session_id: 't-mine' });
      box.writeRun([runningJob('Child', 60, 2)], { session_id: 't-child' });
      box.writeRun([runningJob('Unnamed', 60, 3)], { caller: '', session_id: '' });
      box.writeRun([runningJob('Claude', 60, 1)], { caller: 'claude' });
      box.writeRun([runningJob('Window', 60, 1)], { session_id: 't-other' });
      const rows = await box.barJobRows(120, 'full', { CODEX_HUD_THREAD_ID: 't-mine' });
      assert.deepEqual(jobNames(rows), ['Mine', 'Child', 'Unnamed']);
    });
  });

  void it('does not show the runs of other threads while its own thread has no rollout yet', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-other', []);
      box.writeRun([runningJob('Window', 60, 1)], { session_id: 't-other' });
      box.writeRun([runningJob('Mine', 60, 1)], { session_id: 't-new' });
      assert.deepEqual(jobNames(await box.barJobRows(120, 'full', { CODEX_HUD_THREAD_ID: 't-new' })), ['Mine']);
      const frame = await box.runCliText(['bar', '--thread', 't-new']);
      assert.match(frame, /◐ Mine/);
      assert.doesNotMatch(frame, /Window/);
    });
  });

  void it('shows every Codex run of the project when the session is only a guess', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-elsewhere', [], `${box.project}-other`);
      box.writeRun([runningJob('First', 60, 1)], { session_id: 't-1' });
      box.writeRun([runningJob('Second', 60, 2)], { session_id: 't-2' });
      box.writeRun([runningJob('Claude', 60, 1)], { caller: 'claude' });
      box.writeRun([runningJob('Elsewhere', 60, 1)], { session_id: 't-elsewhere', cwd: `${box.project}-other` });
      assert.deepEqual(jobNames(await box.barJobRows()), ['First', 'Second']);
      box.writeThread('t-1', []);
      assert.deepEqual(jobNames(await box.barJobRows()), ['First', 'Second']);
      assert.match(await box.runCliText(['bar', '--thread', '']), /◐ First/);
    });
  });

  void it('filters by a thread prefix only when it names one thread', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-abc-1', []);
      box.writeThread('t-abc-2', []);
      box.writeRun([runningJob('One', 60, 1)], { session_id: 't-abc-1' });
      box.writeRun([runningJob('Two', 60, 2)], { session_id: 't-abc-2' });
      const shownFor = async (id: string) => jobNames(await box.barJobRows(120, 'full', { CODEX_HUD_THREAD_ID: id }));
      assert.deepEqual(await shownFor('t-abc'), ['One', 'Two']);
      assert.deepEqual(await shownFor('t-abc-2'), ['Two']);
      box.writeThread('t-abc-20', []);
      assert.deepEqual(await shownFor('t-abc-2'), ['Two']);
      assert.deepEqual(await shownFor('t-abc-1'), ['One']);
    });
  });

  void it('keeps the runs of subagents it could not record', async () => {
    await withAgentProgressSandbox(async (box) => {
      const subagents = Array.from({ length: 33 }, (_, i) => `t-child-${i}`);
      box.writeThread('t-mine', subagents);
      box.writeRun([runningJob('Last', 60, 1)], { session_id: 't-child-32' });
      assert.deepEqual(jobNames(await box.barJobRows(120, 'full', { CODEX_HUD_THREAD_ID: 't-mine' })), ['Last']);
    });
  });

  void it('names the client of every run of the project in watch', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeThread('t-mine', []);
      box.writeRun([runningJob('Mine', 60, 3)], { session_id: 't-mine' });
      box.writeRun([runningJob('Window', 60, 4)], { session_id: 't-other' });
      box.writeRun([runningJob('Claude', 60, 5)], { caller: 'claude', session_id: 'c-1' });
      const frame = await box.runCliText(['watch', '--once', '--thread', 't-mine']);
      assert.match(frame, /Agent Progress \(3\)\n/);
      assert.match(frame, /◐ Mine .* · 3s ago · from Codex\n/);
      assert.match(frame, /◐ Window .* · 4s ago · from Codex\n/);
      assert.match(frame, /◐ Claude .* · 5s ago · from Claude\n/);

      box.writeRun([runningJob('Unnamed', 60, 1)], { caller: '' });
      const all = await box.runCliText(['watch', '--once']);
      assert.match(all, /◐ Unnamed .* · active\n/);
      assert.match(all, /◐ Claude /);
      assert.doesNotMatch(all, /more/);
    });
  });

  void it('shows runs from the same, a parent, or a nested directory, and no other project', async () => {
    await withAgentProgressSandbox(async (box) => {
      const nested = path.join(box.project, 'packages', 'app');
      mkdirSync(nested, { recursive: true });
      box.writeRun([runningJob('Same', 60, 5)]);
      box.writeRun([runningJob('Parent', 60, 6)], { cwd: path.dirname(box.project) });
      box.writeRun([runningJob('Nested', 60, 7)], { cwd: nested });
      box.writeRun([runningJob('Sibling', 60, 1)], { cwd: `${box.project}-other` });
      const names = (await box.barJobRows()).map((row) => row.split(' ')[1]);
      assert.deepEqual(names, ['Same', 'Parent', 'Nested']);
    });
  });

  void it('orders running jobs by latest activity, then queued, then finished, and states the overflow', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([
        finishedJob('Older', 'success', 60, 50),
        finishedJob('Newer', 'failed', 60, 20),
        runningJob('Waiting', 60, 60, { state: 'queued' }),
      ]);
      box.writeRun([runningJob('Slow', 60, 30), runningJob('Fresh', 60, 4)]);
      const rows = await box.barJobRows();
      assert.deepEqual(
        rows.slice(0, 3).map((row) => row.split(' ')[1]),
        ['Fresh', 'Slow', 'Waiting'],
      );
      assert.deepEqual(rows.slice(3), ['… +2 more']);
    });
  });

  void it('skips malformed, unknown-version, oversized, and symlinked files without losing valid ones', async () => {
    await withAgentProgressSandbox(async (box) => {
      const brokenJobs = [
        { steps: '17' },
        { state: 'paused' },
        { title: undefined },
        { last_at: null },
        { action: { kind: 'run' } },
        { state: 'success' },
      ];
      for (const broken of brokenJobs) {
        box.writeRun([runningJob('Good', 60, 1), runningJob('Bad', 60, 1, broken)]);
      }
      box.writeRun([runningJob('Bad', 60, 1)], { version: 2 });
      box.writeRun([runningJob('Bad', 60, 1)], { pid: 'x' });
      box.writeRun([runningJob('Bad', 60, 1)], { pid: 2 ** 31 });
      box.writeRun([runningJob('Bad', 60, 1)], { cwd: `${box.project}/x\0y` });
      box.writeRun([runningJob('Bad', 60, 1)], { session_id: 7 });
      box.writeRun([runningJob('Bad', 60, 1)], { padding: 'x'.repeat(200_000) });
      const linked = box.writeRun([runningJob('Bad', 60, 1)]);
      renameSync(linked, path.join(box.project, 'target.json'));
      if (process.platform !== 'win32') symlinkSync(path.join(box.project, 'target.json'), linked);
      writeFileSync(path.join(box.progressDir, `${NOW_SEC * 1000}-7.json`), '{"version": 1, "jobs"');
      assert.deepEqual(await box.barJobRows(), []);

      box.writeRun([runningJob('Valid', 60, 1)], { future_field: { nested: true } });
      assert.deepEqual(await box.barJobRows(), ['◐ Valid Valid task 01:00 · run pnpm test · 17 steps · active']);
    });
  });

  void it('still shows a run that newer dispatches of other projects outnumber', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4)]);
      for (let i = 0; i < 100; i += 1) box.writeRun([runningJob('Other', 60, 1)], { cwd: `${box.project}-other` });
      assert.deepEqual(await box.barJobRows(), ['◐ Gemini Gemini task 03:42 · run pnpm test · 17 steps · 4s ago']);
    });
  });

  void it('is not slowed down by a very long cwd', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4)]);
      box.writeRun([runningJob('Deep', 60, 1)], { cwd: `/${'a/'.repeat(30_000)}` });
      const startedMs = performance.now();
      assert.equal((await box.barJobRows()).length, 1);
      assert.ok(performance.now() - startedMs < 2000);
    });
  });

  void it('keeps the jobs on a single-line bar however full the frame is', async () => {
    await withAgentProgressSandbox(async (box) => {
      const lineAt = (width: number): Promise<string> =>
        box.runCliText(['bar', '--preset', 'full', '--single-line', '--width', String(width)]);
      const withoutJobs = await lineAt(120);
      box.writeRun([runningJob('Gemini', 222, 4)]);
      assert.match(await lineAt(120), / │ ◐ Gemini .*03:42.* · 4s ago\n$/);
      box.writeRun([finishedJob('Grok', 'failed', 12, 20, 'quota exhausted')]);
      assert.match(await lineAt(160), /◐ Gemini .*03:42.* │ ✗ Grok .*00:12 · failed: quota exhausted\n$/);
      assert.match(await lineAt(30), /◐ Gemini 03:42\n$/);
      for (const width of [30, 40, 60, 80, 120, 200]) {
        const line = (await lineAt(width)).trimEnd();
        assert.ok(line.includes('◐ G') && visibleLen(line) < width, `${width}: ${line}`);
      }
      assert.ok(!withoutJobs.includes('Gemini'));
    });
  });

  void it('strips terminal escapes, control characters, and bidi overrides from foreign text', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([
        runningJob('Gem\u202eini', 60, 5, {
          title: `${ESC}]8;;https://evil.example${ESC}\\Rewrite${ESC}]8;;${ESC}\\\r\nintro${ESC}[2J`,
          action: { kind: 'run', target: `${ESC}[31mpnpm\u0007 test\u009b0m` },
        }),
      ]);
      assert.deepEqual(await box.barJobRows(), ['◐ Gemini Rewrite intro 01:00 · run pnpm test · 17 steps · 5s ago']);
    });
  });

  void it('drops steps, then the action, then the title as width shrinks, never the glyph, name, or time', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4, { title: '重写开头' })]);
      const rowAt = async (width: number): Promise<string | undefined> => (await box.barJobRows(width))[0];
      assert.equal(await rowAt(60), '◐ Gemini 重写开头 03:42 · run pnpm test · 17 steps · 4s ago');
      assert.equal(await rowAt(50), '◐ Gemini 重写开头 03:42 · run pnpm test · 4s ago');
      assert.equal(await rowAt(45), '◐ Gemini 重写开头 03:42 · run pnpm… · 4s ago');
      assert.equal(await rowAt(35), '◐ Gemini 重写开头 03:42 · 4s ago');
      assert.equal(await rowAt(30), '◐ Gemini 重写… 03:42 · 4s ago');
      assert.equal(await rowAt(20), '◐ Gemini 03:42');
    });
  });

  void it('appears under every preset', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 60, 5)]);
      for (const preset of PRESET_IDS) {
        assert.equal((await box.barJobRows(120, preset)).length, 1, preset);
      }
    });
  });

  void it('lists the same rows in the watch overview', async () => {
    await withAgentProgressSandbox(async (box) => {
      box.writeRun([runningJob('Gemini', 222, 4)], { caller: '' });
      const [row] = await box.barJobRows();
      const frame = await box.runCliText(['watch', '--once']);
      assert.ok(frame.includes(`Agent Progress (1)\n  ${row}\n`), frame);
    });
  });

  void it('falls back to XDG_STATE_HOME and then to ~/.local/state', async () => {
    await withAgentProgressSandbox(async (box) => {
      const filePath = box.writeRun([runningJob('Gemini', 60, 5)]);
      const home = path.dirname(box.project);
      const argv = ['bar', '--preset', 'zen'];
      for (const stateHome of [path.join(home, 'state'), path.join(home, '.local', 'state')]) {
        const dir = path.join(stateHome, 'agent-progress');
        const env = { AGENT_PROGRESS_DIR: '', XDG_STATE_HOME: stateHome.includes('.local') ? '' : stateHome };
        assert.doesNotMatch(await box.runCliText(argv, env), /Gemini/);
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, path.basename(filePath)), readFileSync(filePath));
        assert.match(await box.runCliText(argv, env), /◐ Gemini/);
      }
    });
  });

  void it('never writes to the progress directory', async () => {
    await withAgentProgressSandbox(async (box) => {
      const filePath = box.writeRun([finishedJob('Gemini', 'success', 60, 90_000)], { closed_at: NOW_SEC - 90_000 });
      const before = readFileSync(filePath, 'utf8');
      await box.barJobRows();
      assert.deepEqual(readdirSync(box.progressDir), [path.basename(filePath)]);
      assert.equal(readFileSync(filePath, 'utf8'), before);
    });
  });
});
