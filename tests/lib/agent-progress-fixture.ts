import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { runCli } from '../../src/cli-entry.ts';
import { createRuntimeContext, type RuntimeContext } from '../../src/platform/runtime-context.ts';

export const NOW_SEC: number = Date.parse('2026-11-28T12:00:00.000Z') / 1000;

export type JsonObject = Record<string, unknown>;

/** A running job started `ageSec` ago and last heard from `silentSec` ago. */
export function runningJob(name: string, ageSec: number, silentSec: number, extra: JsonObject = {}): JsonObject {
  return {
    id: name.toLowerCase(),
    agent: 'example-cli',
    name,
    title: `${name} task`,
    state: 'running',
    started_at: NOW_SEC - ageSec,
    last_at: NOW_SEC - silentSec,
    ended_at: null,
    action: { kind: 'run', target: 'pnpm test' },
    steps: 17,
    reason: '',
    ...extra,
  };
}

/** A finished job that took `tookSec` and ended `endedAgoSec` ago. */
export function finishedJob(
  name: string,
  state: string,
  tookSec: number,
  endedAgoSec: number,
  reason = '',
): JsonObject {
  const endedAt = NOW_SEC - endedAgoSec;
  return runningJob(name, 0, 0, {
    state,
    started_at: endedAt - tookSec,
    last_at: endedAt,
    ended_at: endedAt,
    reason,
  });
}

export function exitedPid(): number {
  return spawnSync(process.execPath, ['-e', ''], { timeout: 10_000, windowsHide: true }).pid;
}

export interface AgentProgressSandbox {
  readonly project: string;
  readonly progressDir: string;
  readonly writeRun: (jobs: readonly JsonObject[], extra?: JsonObject) => string;
  /** Records a Codex thread of the project, or of `cwd`. */
  readonly writeThread: (threadId: string, subagentIds: readonly string[], cwd?: string) => void;
  readonly createContext: (overrides?: Partial<RuntimeContext>) => RuntimeContext;
  /** Rows that `codex-hud bar` adds to the frame it renders without any progress file. */
  readonly barJobRows: (width?: number, preset?: string, env?: Record<string, string>) => Promise<string[]>;
  readonly runCliText: (argv: readonly string[], env?: Record<string, string>) => Promise<string>;
}

export async function withAgentProgressSandbox(body: (box: AgentProgressSandbox) => Promise<void>): Promise<void> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'codex-hud-progress-')));
  const project = path.join(base, 'project');
  const progressDir = path.join(base, 'progress');
  const emptyDir = path.join(base, 'empty');
  for (const dir of [project, progressDir, emptyDir]) mkdirSync(dir);
  let fileCount = 0;

  const createContext = (overrides: Partial<RuntimeContext> = {}): RuntimeContext =>
    createRuntimeContext({
      homedir: base,
      cwd: project,
      stdin: new PassThrough(),
      stderr: { write: () => true },
      nowMs: () => NOW_SEC * 1000,
      ...overrides,
      env: {
        HOME: base,
        USERPROFILE: base,
        CODEX_HOME: path.join(base, 'codex-home'),
        XDG_CONFIG_HOME: path.join(base, 'config'),
        XDG_CACHE_HOME: path.join(base, 'cache'),
        APPDATA: path.join(base, 'config'),
        LOCALAPPDATA: path.join(base, 'cache'),
        AGENT_PROGRESS_DIR: progressDir,
        ...overrides.env,
      },
    });

  const runCliText = async (argv: readonly string[], env: Record<string, string> = {}): Promise<string> => {
    const chunks: string[] = [];
    const stdout = {
      columns: 120,
      write(chunk: string): boolean {
        chunks.push(chunk);
        return true;
      },
    };
    await runCli([...argv, '--cwd', project, '--no-color'], createContext({ stdout, env }));
    return chunks.join('');
  };

  const barJobRows = async (width = 120, preset = 'full', env: Record<string, string> = {}): Promise<string[]> => {
    const argv = ['bar', '--preset', preset, '--width', String(width)];
    const withoutJobs = await runCliText(argv, { ...env, AGENT_PROGRESS_DIR: emptyDir });
    const withJobs = await runCliText(argv, env);
    if (withoutJobs.length === 0 || !withJobs.startsWith(withoutJobs)) {
      throw new Error(`job rows must only append to the frame:\n${withoutJobs}---\n${withJobs}`);
    }
    return withJobs.slice(withoutJobs.length).split('\n').filter(Boolean);
  };

  const writeRun = (jobs: readonly JsonObject[], extra: JsonObject = {}): string => {
    fileCount += 1;
    const filePath = path.join(progressDir, `${NOW_SEC * 1000 + fileCount}-${process.pid}.json`);
    const run = {
      version: 1,
      source: 'example-runner',
      pid: process.pid,
      caller: 'codex',
      cwd: project,
      started_at: NOW_SEC - 900,
      closed_at: null,
      jobs,
      ...extra,
    };
    writeFileSync(filePath, JSON.stringify(run), { mode: 0o600 });
    return filePath;
  };

  const writeThread = (threadId: string, subagentIds: readonly string[], cwd = project): void => {
    const dayDir = path.join(base, 'codex-home', 'sessions', '2026', '11', '28');
    mkdirSync(dayDir, { recursive: true });
    const timestamp = new Date((NOW_SEC - 60) * 1000).toISOString();
    const lines = [
      { timestamp, type: 'session_meta', payload: { id: threadId, cwd } },
      ...subagentIds.map((id) => ({
        timestamp,
        type: 'event_msg',
        payload: { type: 'item_completed', item: { type: 'SubAgentActivity', agent_thread_id: id, kind: 'completed' } },
      })),
    ];
    const text = lines.map((line) => `${JSON.stringify(line)}\n`).join('');
    writeFileSync(path.join(dayDir, `rollout-2026-11-28T11-59-00-${threadId}.jsonl`), text);
  };

  try {
    await body({ project, progressDir, writeRun, writeThread, createContext, barJobRows, runCliText });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
