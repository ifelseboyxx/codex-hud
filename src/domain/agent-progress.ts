import { isFiniteNum, isPlainObject, nonEmptyStr } from './guards.ts';
import { truncatePlainChars } from './text.ts';

const SUPPORTED_VERSION = 1;
const QUIET_AFTER_MS = 90_000;
const STALLED_AFTER_MS = 300_000;
const FINISHED_LINGER_MS = 30_000;
const INTERRUPTED_LINGER_MS = 600_000;
const MAX_UNIX_SEC = 8.64e12;
const MAX_PID = 2 ** 31 - 1;
const MAX_NAME_CHARS = 24;
const MAX_TEXT_CHARS = 120;
const ACTION_LABELS: ReadonlyMap<string, string> = new Map([
  ['read', 'read'],
  ['search', 'search'],
  ['edit', 'edit'],
  ['run', 'run'],
  ['tool', 'use'],
  ['think', 'thinking'],
  ['reply', 'replying'],
]);
const CLIENT_NAMES: ReadonlyMap<string, string> = new Map([
  ['agy', 'Gemini'],
  ['claude', 'Claude'],
  ['codebuddy', 'CodeBuddy'],
  ['codex', 'Codex'],
  ['grok', 'Grok'],
  ['kimi', 'Kimi'],
  ['mcode', 'MiniMax'],
  ['opencode', 'OpenCode'],
  ['traecli', 'TRAE'],
]);
const LONE_SURROGATE_RE = /\p{Surrogate}/gu;

export type FinishedAgentJobState = 'success' | 'failed' | 'timeout' | 'timeout_partial' | 'cancelled';
const FINISHED_STATES: ReadonlySet<string> = new Set<FinishedAgentJobState>([
  'success',
  'failed',
  'timeout',
  'timeout_partial',
  'cancelled',
]);

/** How a job reads right now: its recorded state refined by silence and by whether its dispatcher still runs. */
export type AgentJobPhase = 'queued' | 'running' | 'quiet' | 'stalled' | 'interrupted' | FinishedAgentJobState;

export interface RawAgentJob {
  readonly name: string;
  readonly title: string;
  readonly state: 'queued' | 'running' | FinishedAgentJobState;
  readonly startedAtMs: number;
  readonly lastAtMs: number;
  readonly endedAtMs: number | null;
  readonly action: string;
  readonly steps: number;
  readonly reason: string;
}

export interface RawAgentRun {
  readonly closedAtMs: number | null;
  readonly jobs: readonly RawAgentJob[];
  readonly isDispatcherAlive: boolean;
  /** Client to name on the rows; empty when unknown, or when every row belongs to the displayed session. */
  readonly dispatcher?: string;
}

export interface ParsedAgentProgressFile extends Omit<RawAgentRun, 'isDispatcherAlive' | 'dispatcher'> {
  readonly pid: number;
  /** Dispatching client, or an empty string when the writer could not tell. */
  readonly caller: string;
  readonly sessionId: string | undefined;
  readonly cwd: string;
}

export interface ResolvedAgentJob extends Pick<RawAgentJob, 'name' | 'title' | 'action' | 'steps' | 'reason'> {
  readonly phase: AgentJobPhase;
  readonly dispatcher: string;
  readonly elapsedSec: number;
  readonly silentSec: number;
}

function parseUnixSecToMs(raw: unknown): number | null {
  return isFiniteNum(raw) && raw >= 0 && raw <= MAX_UNIX_SEC ? raw * 1000 : null;
}

function cleanText(raw: string, maxChars: number): string {
  // JSON.stringify escapes a lone surrogate, and Codex's strict JSON decoder then rejects the whole UiTree.
  return truncatePlainChars(raw.replace(LONE_SURROGATE_RE, '\uFFFD'), maxChars);
}

export function clientName(caller: string): string {
  return CLIENT_NAMES.get(caller) ?? cleanText(caller, MAX_NAME_CHARS);
}

function parseAction(raw: unknown): string | null {
  if (raw === null) return '';
  if (!isPlainObject(raw) || typeof raw.kind !== 'string' || typeof raw.target !== 'string') return null;
  const label = ACTION_LABELS.get(raw.kind);
  return label === undefined ? null : cleanText(`${label} ${raw.target}`, MAX_TEXT_CHARS);
}

function isFinishedState(raw: string): raw is FinishedAgentJobState {
  return FINISHED_STATES.has(raw);
}

function parseJob(raw: unknown): RawAgentJob | null {
  if (!isPlainObject(raw)) return null;
  const { id, agent, name, title, state, steps, reason } = raw;
  if (typeof id !== 'string' || typeof agent !== 'string' || typeof name !== 'string') return null;
  if (typeof title !== 'string' || typeof state !== 'string' || typeof reason !== 'string') return null;
  if (typeof steps !== 'number' || !Number.isSafeInteger(steps) || steps < 0) return null;
  const isFinished = isFinishedState(state);
  if (!isFinished && state !== 'queued' && state !== 'running') return null;

  const startedAtMs = parseUnixSecToMs(raw.started_at);
  const lastAtMs = parseUnixSecToMs(raw.last_at);
  const endedAtMs = parseUnixSecToMs(raw.ended_at);
  const action = parseAction(raw.action);
  if (startedAtMs === null || lastAtMs === null || action === null) return null;
  if (isFinished ? endedAtMs === null : raw.ended_at !== null) return null;

  const cleanName = cleanText(name, MAX_NAME_CHARS);
  return {
    name: cleanName.length > 0 ? cleanName : cleanText(agent, MAX_NAME_CHARS),
    title: cleanText(title, MAX_TEXT_CHARS),
    state,
    startedAtMs,
    lastAtMs,
    endedAtMs,
    action,
    steps,
    reason: cleanText(reason, MAX_TEXT_CHARS),
  };
}

/** Parses one Agent Progress v1 file (docs/host-contracts.md §5); any missing or mistyped field rejects it whole. */
export function parseAgentProgressFile(raw: unknown): ParsedAgentProgressFile | null {
  if (!isPlainObject(raw) || raw.version !== SUPPORTED_VERSION) return null;
  const { source, pid, caller, session_id: sessionId, cwd } = raw;
  if (typeof source !== 'string' || typeof caller !== 'string' || typeof cwd !== 'string') return null;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1 || pid > MAX_PID) return null;
  if (sessionId !== undefined && typeof sessionId !== 'string') return null;
  if (cwd.includes('\0')) return null;
  const closedAtMs = parseUnixSecToMs(raw.closed_at);
  if (parseUnixSecToMs(raw.started_at) === null || (closedAtMs === null && raw.closed_at !== null)) return null;
  if (!Array.isArray(raw.jobs)) return null;

  const jobs: RawAgentJob[] = [];
  for (const item of raw.jobs) {
    const job = parseJob(item);
    if (job === null) return null;
    jobs.push(job);
  }
  return { pid, caller, sessionId: nonEmptyStr(sessionId), cwd, closedAtMs, jobs };
}

function isRunVisible(run: RawAgentRun, nowMs: number): boolean {
  if (run.closedAtMs !== null) return nowMs - run.closedAtMs <= FINISHED_LINGER_MS;
  if (run.isDispatcherAlive) return true;
  return run.jobs.some((job) => nowMs - job.lastAtMs <= INTERRUPTED_LINGER_MS);
}

function resolvePhase(job: RawAgentJob, run: RawAgentRun, nowMs: number): AgentJobPhase {
  if (job.state !== 'queued' && job.state !== 'running') return job.state;
  if (run.closedAtMs !== null || !run.isDispatcherAlive) return 'interrupted';
  if (job.state === 'queued') return 'queued';
  const silentMs = nowMs - job.lastAtMs;
  if (silentMs >= STALLED_AFTER_MS) return 'stalled';
  return silentMs >= QUIET_AFTER_MS ? 'quiet' : 'running';
}

function phaseRank(phase: AgentJobPhase): number {
  if (phase === 'running' || phase === 'quiet' || phase === 'stalled') return 0;
  return phase === 'queued' ? 1 : 2;
}

function wholeSec(ms: number): number {
  return Math.max(0, Math.floor(ms / 1000));
}

/** Visible jobs in display order: running by latest activity, then queued, then finished by latest end. */
export function resolveAgentJobs(runs: readonly RawAgentRun[], nowMs: number): ResolvedAgentJob[] {
  return runs
    .filter((run) => isRunVisible(run, nowMs))
    .flatMap((run) =>
      run.jobs.map((job) => ({ job, dispatcher: run.dispatcher ?? '', phase: resolvePhase(job, run, nowMs) })),
    )
    .sort(
      (a, b) =>
        phaseRank(a.phase) - phaseRank(b.phase) ||
        (b.job.endedAtMs ?? b.job.lastAtMs) - (a.job.endedAtMs ?? a.job.lastAtMs),
    )
    .map(({ job, dispatcher, phase }) => {
      const endMs = job.endedAtMs ?? (phase === 'interrupted' ? job.lastAtMs : nowMs);
      return {
        name: job.name,
        title: job.title,
        action: job.action,
        steps: job.steps,
        reason: job.reason,
        phase,
        dispatcher,
        elapsedSec: wholeSec(endMs - job.startedAtMs),
        silentSec: wholeSec(nowMs - job.lastAtMs),
      };
    });
}
