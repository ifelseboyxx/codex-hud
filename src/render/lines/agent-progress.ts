import type { AgentJobPhase, ResolvedAgentJob } from '../../domain/agent-progress.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';

export const MAX_AGENT_JOB_ROWS: number = 3;
const MAX_SUMMARY_TITLE_COLS = 16;
const MAX_SUMMARY_REASON_COLS = 24;
const MAX_TITLE_COLS = 40;
const MAX_ACTION_COLS = 48;
const ACTIVE_WITHIN_SEC = 3;

export interface AgentRowSpan {
  readonly text: string;
  readonly color: 'white' | 'gray' | 'magenta' | 'cyan' | 'green' | 'yellow' | 'red';
}

interface PhaseLook {
  readonly glyph: string;
  readonly color: AgentRowSpan['color'];
  readonly statusColor?: AgentRowSpan['color'];
  readonly status: (job: ResolvedAgentJob) => string;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatClock(totalSec: number): string {
  const hours = Math.floor(totalSec / 3600);
  const clock = `${pad2(Math.floor((totalSec % 3600) / 60))}:${pad2(totalSec % 60)}`;
  return hours > 0 ? `${hours}:${clock}` : clock;
}

function formatSilence(totalSec: number): string {
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  return mins < 60 ? `${mins}m${pad2(totalSec % 60)}s` : `${Math.floor(mins / 60)}h${pad2(mins % 60)}m`;
}

const PHASE_LOOKS: Readonly<Record<AgentJobPhase, PhaseLook>> = {
  running: {
    glyph: '◐',
    color: 'yellow',
    statusColor: 'gray',
    status: ({ silentSec }) => (silentSec < ACTIVE_WITHIN_SEC ? 'active' : `${formatSilence(silentSec)} ago`),
  },
  quiet: { glyph: '◌', color: 'yellow', status: ({ silentSec }) => `quiet ${formatSilence(silentSec)}` },
  stalled: { glyph: '!', color: 'yellow', status: ({ silentSec }) => `no activity ${formatSilence(silentSec)}` },
  queued: { glyph: '○', color: 'gray', status: () => 'queued' },
  success: { glyph: '✓', color: 'green', status: () => 'done' },
  failed: { glyph: '✗', color: 'red', status: () => 'failed' },
  timeout: { glyph: '✗', color: 'red', status: () => 'timed out' },
  timeout_partial: { glyph: '✗', color: 'red', status: () => 'timed out, partial result' },
  cancelled: { glyph: '–', color: 'gray', status: () => 'cancelled' },
  interrupted: { glyph: '✗', color: 'red', status: () => 'interrupted' },
};

/** Only these outcomes carry a reason; one left on any other state would contradict its status. */
function shownReason(job: ResolvedAgentJob): string {
  return job.phase === 'failed' || job.phase === 'timeout' || job.phase === 'timeout_partial' ? job.reason : '';
}

interface RowFields {
  name: string;
  title: string;
  action: string;
  steps: string;
  status: string;
  reason: string;
  dispatcher: string;
}

/** Least important first. A field shortens to no less than `minCols`; without one it is dropped whole. */
const SHRINK_ORDER: ReadonlyArray<{ readonly key: keyof RowFields; readonly minCols?: number }> = [
  { key: 'steps' },
  { key: 'action', minCols: 8 },
  { key: 'reason', minCols: 8 },
  { key: 'title', minCols: 4 },
  { key: 'dispatcher' },
  { key: 'status' },
  { key: 'name', minCols: 1 },
];

function composeRow(fields: RowFields, clock: string, look: PhaseLook): AgentRowSpan[] {
  const spans: AgentRowSpan[] = [
    { text: look.glyph, color: look.color },
    { text: ` ${fields.name}`, color: 'magenta' },
  ];
  if (fields.title.length > 0) spans.push({ text: ` ${fields.title}`, color: 'white' });
  spans.push({ text: ` ${clock}`, color: 'cyan' });
  if (fields.action.length > 0) spans.push({ text: ` · ${fields.action}`, color: 'gray' });
  if (fields.steps.length > 0) spans.push({ text: ` · ${fields.steps}`, color: 'gray' });
  if (fields.status.length > 0) {
    const reason = fields.reason.length > 0 ? `: ${fields.reason}` : '';
    spans.push({ text: ` · ${fields.status}${reason}`, color: look.statusColor ?? look.color });
  }
  if (fields.dispatcher.length > 0) spans.push({ text: ` · ${fields.dispatcher}`, color: 'gray' });
  return spans;
}

function rowCols(spans: readonly AgentRowSpan[]): number {
  return spans.reduce((cols, span) => cols + visibleLen(span.text), 0);
}

function buildJobRow(job: ResolvedAgentJob, budgetCols: number): AgentRowSpan[] {
  const look = PHASE_LOOKS[job.phase];
  const clock = formatClock(job.elapsedSec);
  const isLive = job.phase === 'running' || job.phase === 'quiet' || job.phase === 'stalled';
  const fields: RowFields = {
    name: job.name,
    title: truncateToWidth(job.title, MAX_TITLE_COLS),
    action: isLive ? truncateToWidth(job.action, MAX_ACTION_COLS) : '',
    steps: isLive && job.steps > 0 ? `${job.steps} ${job.steps === 1 ? 'step' : 'steps'}` : '',
    status: look.status(job),
    reason: shownReason(job),
    dispatcher: job.dispatcher.length > 0 ? `from ${job.dispatcher}` : '',
  };
  let spans = composeRow(fields, clock, look);
  for (const { key, minCols } of SHRINK_ORDER) {
    const excess = rowCols(spans) - budgetCols;
    if (excess <= 0) break;
    const cols = visibleLen(fields[key]) - excess;
    fields[key] = minCols !== undefined && cols >= minCols ? truncateToWidth(fields[key], cols) : '';
    spans = composeRow(fields, clock, look);
  }
  return spans;
}

/** Every job on one row, for surfaces without a row per job. Titles go first, then failure reasons, then the last jobs. */
function buildSummaryRow(jobs: readonly ResolvedAgentJob[], budgetCols: number): AgentRowSpan[] {
  const compose = (count: number, hasTitles: boolean, hasReasons: boolean): AgentRowSpan[] => {
    const spans = jobs.slice(0, count).flatMap((job, idx): AgentRowSpan[] => {
      const look = PHASE_LOOKS[job.phase];
      const title = hasTitles ? truncateToWidth(job.title, MAX_SUMMARY_TITLE_COLS) : '';
      const reason = hasReasons ? truncateToWidth(shownReason(job), MAX_SUMMARY_REASON_COLS) : '';
      const status = look.status(job);
      const fields: RowFields = { name: job.name, title, action: '', steps: '', status, reason, dispatcher: '' };
      const row = composeRow(fields, formatClock(job.elapsedSec), look);
      return idx > 0 ? [{ text: ' │ ', color: 'gray' }, ...row] : row;
    });
    if (count < jobs.length) spans.push({ text: ` │ +${jobs.length - count} more`, color: 'gray' });
    return spans;
  };
  const most = Math.min(jobs.length, MAX_AGENT_JOB_ROWS);
  const withTitles = compose(most, true, true);
  if (rowCols(withTitles) <= budgetCols) return withTitles;
  for (let count = most; count > 0; count -= 1) {
    for (const hasReasons of [true, false]) {
      const row = compose(count, false, hasReasons);
      if (rowCols(row) <= budgetCols) return row;
    }
  }
  // Too narrow even for one job and the count: the first job alone still shows its name and time.
  return jobs.slice(0, 1).flatMap((job) => buildJobRow(job, budgetCols));
}

/** One full row per job when they all fit in `maxRows`, else a single row that names every job. */
export function buildCappedAgentJobRows(
  jobs: readonly ResolvedAgentJob[],
  maxRows: number,
  budgetCols: number,
): AgentRowSpan[][] {
  if (jobs.length > maxRows) return [buildSummaryRow(jobs, budgetCols)];
  return jobs.map((job) => buildJobRow(job, budgetCols));
}

function paintRow(row: readonly AgentRowSpan[], palette: AnsiPalette): string {
  return row.map((span) => `${palette[span.color]}${span.text}${palette.reset}`).join('');
}

/** All jobs on one painted row; empty when there are none. */
export function renderAgentJobSummary(
  jobs: readonly ResolvedAgentJob[],
  palette: AnsiPalette,
  budgetCols: number,
): string {
  const [row] = jobs.length > 0 ? buildCappedAgentJobRows(jobs, 1, budgetCols) : [];
  return row !== undefined ? truncateToWidth(paintRow(row, palette), budgetCols) : '';
}

export function renderAgentJobLines(
  jobs: readonly ResolvedAgentJob[],
  palette: AnsiPalette,
  budgetCols: number,
  maxRows: number,
): string[] {
  const rows = jobs.slice(0, maxRows).map((job) => buildJobRow(job, budgetCols));
  const hidden = jobs.length - rows.length;
  if (hidden > 0) rows.push([{ text: `… +${hidden} more`, color: 'gray' }]);
  return rows.map((row) => paintRow(row, palette));
}
