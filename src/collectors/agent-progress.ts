import { readdirSync } from 'node:fs';
import path from 'node:path';

import {
  clientName,
  type ParsedAgentProgressFile,
  parseAgentProgressFile,
  type RawAgentRun,
} from '../domain/agent-progress.ts';
import { isSameOrDescendantPath } from '../domain/path-policy.ts';
import { lstatIfPresentSync, readRegularJsonBoundedSync } from '../platform/atomic-fs.ts';
import { isPidAlive } from '../platform/file-lock.ts';
import { resolveAgentProgressDir, type RuntimeContext } from '../platform/runtime-context.ts';
import { realpathStrictSync } from '../platform/safe-path.ts';

const HOST_CALLER = 'codex';
const RUN_FILE_RE = /^(\d{1,15})-\d+\.json$/;
// Above a busy day of dispatches: files of other projects count too, and must not push this project's out.
const MAX_READ_FILES = 256;
const MAX_RUN_FILE_BYTES = 128 * 1024;

function listNewestRunFiles(dir: string): string[] {
  try {
    if (lstatIfPresentSync(dir)?.isDirectory() !== true) return [];
    const dispatchedAt = (name: string): number => Number(RUN_FILE_RE.exec(name)?.[1] ?? 0);
    return readdirSync(dir)
      .filter((name) => RUN_FILE_RE.test(name))
      .sort((a, b) => dispatchedAt(b) - dispatchedAt(a))
      .slice(0, MAX_READ_FILES)
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

/** Resolves once and never walks up the path: `cwd` is untrusted, and each level of a long one costs a syscall. */
function canonicalDir(dir: string): string {
  return realpathStrictSync(dir) ?? path.resolve(dir);
}

/** Several clients and windows can share one project. A run that does not say who dispatched it stays visible. */
function isOwnRun(run: ParsedAgentProgressFile, threadIds: readonly string[]): boolean {
  if (run.caller !== '' && run.caller !== HOST_CALLER) return false;
  return threadIds.length === 0 || run.sessionId === undefined || threadIds.includes(run.sessionId);
}

/**
 * Reads the newest Agent Progress v1 files dispatched in the session's project; unusable files are skipped.
 * `scope` holds the session's thread and its subagents' threads, and is empty when they are not known for certain.
 * `project` keeps the runs of every client and window and names the client of each.
 */
export function collectAgentRuns(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  sessionCwd: string,
  scope: readonly string[] | 'project',
): RawAgentRun[] {
  const runs: RawAgentRun[] = [];
  const sessionDir = canonicalDir(sessionCwd);
  for (const filePath of listNewestRunFiles(resolveAgentProgressDir(ctx))) {
    const file = parseAgentProgressFile(
      readRegularJsonBoundedSync(filePath, MAX_RUN_FILE_BYTES, { platform: ctx.platform }),
    );
    if (file === null || !path.isAbsolute(file.cwd)) continue;
    if (scope !== 'project' && !isOwnRun(file, scope)) continue;
    const runDir = canonicalDir(file.cwd);
    const isSameProject =
      isSameOrDescendantPath(sessionDir, runDir, ctx.platform) ||
      isSameOrDescendantPath(runDir, sessionDir, ctx.platform);
    if (!isSameProject) continue;
    runs.push({
      closedAtMs: file.closedAtMs,
      jobs: file.jobs,
      isDispatcherAlive: isPidAlive(file.pid),
      dispatcher: scope === 'project' ? clientName(file.caller) : '',
    });
  }
  return runs;
}
