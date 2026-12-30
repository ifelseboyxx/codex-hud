import { type Dirent, opendirSync } from 'node:fs';
import path from 'node:path';

import { isPlainObject, nonEmptyStr, parseIsoTimestampMs } from '../domain/guards.ts';
import { isSameOrDescendantPath, toComparePath } from '../domain/path-policy.ts';
import { normalizeApprovalPolicy, normalizeSandboxPolicy } from '../domain/permissions.ts';
import { truncatePlainChars } from '../domain/text.ts';
import { lstatIfPresentSync, readRegularFileRangeSync } from '../platform/atomic-fs.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { resolveCodexHome } from '../platform/runtime-context.ts';
import { realpathExistingPrefixSync, resolveSafeCodexReadPath } from '../platform/safe-path.ts';
import { DEFAULT_SQLITE_MAX_COPY_BYTES, withReadonlyDb } from '../platform/sqlite-readonly.ts';
import { resolveGitRepoRoot } from './git.ts';
import { findRecentHookStates } from './hook-state.ts';

const MAX_DIR_ENTRIES = 5000;
const ROLLOUT_HEADER_BYTES = 16 * 1024;
const ACTIVE_RECENCY_WINDOW_MS = 10 * 60 * 1000;
const SQLITE_PROBE_DEADLINE_MS = 50;
const STATE_SQLITE_RE = /^state_(\d+)\.sqlite$/;

export interface DiscoveredCodexSession {
  readonly threadId: string;
  readonly rolloutPath: string | null;
  readonly cwd: string | null;
  readonly title: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly approvalPolicy: string | null;
  readonly sandboxPolicy: string | null;
  readonly createdAtMs: number | null;
  readonly updatedAtMs: number;
  readonly isLocked: boolean;
  readonly isSubagent: boolean;
}

export interface SessionResolutionResult {
  readonly selected: DiscoveredCodexSession | null;
  /** Thread that an option, the environment, or the tmux pane names. `null` when `selected` is a guess. */
  readonly namedThreadId: string | null;
  readonly sameCwdCount: number;
  readonly candidates: readonly DiscoveredCodexSession[];
}

interface RolloutHeaderMeta {
  readonly threadId: string | null;
  readonly cwd: string | null;
  readonly createdAtMs: number | null;
  readonly isSubagent: boolean;
}

function streamDirEntriesBounded(dirPath: string, limit: number, visit: (entry: Dirent) => boolean | void): void {
  let dir: ReturnType<typeof opendirSync>;
  try {
    dir = opendirSync(dirPath);
  } catch {
    return;
  }
  try {
    let count = 0;
    while (count < limit) {
      const entry = dir.readSync();
      if (entry === null) break;
      count += 1;
      if (visit(entry) === false) break;
    }
  } finally {
    try {
      dir.closeSync();
    } catch {
      // Ignore close failure on directory handle.
    }
  }
}

function readActiveLockIds(codexHome: string): ReadonlySet<string> {
  const lockIds = new Set<string>();
  const lockDir = path.join(codexHome, 'thread-writer-locks');
  streamDirEntriesBounded(lockDir, MAX_DIR_ENTRIES, (entry) => {
    if (entry.isSymbolicLink() || !entry.isFile()) return;
    const name = String(entry.name);
    if (!name.endsWith('.lock') || name.startsWith('.')) return;
    lockIds.add(name.slice(0, -'.lock'.length));
  });
  return lockIds;
}

function findHighestStateSqlite(codexHome: string, platform: NodeJS.Platform): string | null {
  let bestNum = -1;
  let bestName: string | null = null;
  streamDirEntriesBounded(codexHome, MAX_DIR_ENTRIES, (entry) => {
    if (entry.isSymbolicLink() || !entry.isFile()) return;
    const name = String(entry.name);
    const match = STATE_SQLITE_RE.exec(name);
    if (!match?.[1]) return;
    const num = Number.parseInt(match[1], 10);
    if (num > bestNum) {
      bestNum = num;
      bestName = name;
    }
  });
  if (bestName === null) return null;
  return resolveSafeCodexReadPath(codexHome, bestName, { platform });
}

function queryStateSqliteSessions(
  codexHome: string,
  lockIds: ReadonlySet<string>,
  ctx: Pick<RuntimeContext, 'platform' | 'tmpdir' | 'nowMs'>,
): DiscoveredCodexSession[] {
  const dbPath = findHighestStateSqlite(codexHome, ctx.platform);
  if (dbPath === null) return [];

  const deadlineMs = ctx.nowMs() + SQLITE_PROBE_DEADLINE_MS;
  const rows = withReadonlyDb(
    dbPath,
    (db) => {
      const cols = db.prepare('PRAGMA table_info(threads)').all() as Array<{ name?: string }>;
      const colSet = new Set(cols.map((c) => c.name ?? ''));
      if (!colSet.has('id') || !colSet.has('cwd')) return [];
      const presentRecencyCols = ['recency_at', 'recency_at_ms', 'updated_at', 'updated_at_ms'].filter((col) =>
        colSet.has(col),
      );
      const recencyExpr =
        presentRecencyCols.length > 1
          ? `COALESCE(${presentRecencyCols.join(', ')}, 0)`
          : presentRecencyCols.length === 1
            ? `COALESCE(${presentRecencyCols[0]}, 0)`
            : '0';
      const selectCols = [
        'id',
        colSet.has('rollout_path') ? 'rollout_path' : 'NULL AS rollout_path',
        'cwd',
        colSet.has('name') ? 'name' : 'NULL AS name',
        colSet.has('title') ? 'title' : 'NULL AS title',
        colSet.has('model') ? 'model' : 'NULL AS model',
        colSet.has('reasoning_effort') ? 'reasoning_effort' : 'NULL AS reasoning_effort',
        colSet.has('approval_mode') ? 'approval_mode' : 'NULL AS approval_mode',
        colSet.has('sandbox_policy') ? 'sandbox_policy' : 'NULL AS sandbox_policy',
        colSet.has('created_at') ? 'created_at' : 'NULL AS created_at',
        `${recencyExpr} AS recency_ts`,
        colSet.has('thread_source') ? 'thread_source' : 'NULL AS thread_source',
        colSet.has('source') ? 'source' : 'NULL AS source',
        colSet.has('agent_path') ? 'agent_path' : 'NULL AS agent_path',
        colSet.has('attached_thread_parent_id') ? 'attached_thread_parent_id' : 'NULL AS attached_thread_parent_id',
      ];
      const whereParts: string[] = [];
      if (colSet.has('archived_at')) whereParts.push('archived_at IS NULL');
      if (colSet.has('archived')) whereParts.push('(archived IS NULL OR archived = 0)');
      if (colSet.has('thread_source')) {
        whereParts.push("(thread_source IS NULL OR LOWER(thread_source) NOT LIKE '%subagent%')");
      }
      if (colSet.has('source')) whereParts.push("(source IS NULL OR LOWER(source) NOT LIKE '%subagent%')");
      if (colSet.has('agent_path')) whereParts.push("(agent_path IS NULL OR agent_path = '')");
      if (colSet.has('attached_thread_parent_id')) {
        whereParts.push("(attached_thread_parent_id IS NULL OR attached_thread_parent_id = '')");
      }
      if (whereParts.length === 0) whereParts.push('1 = 1');
      const orderCol = presentRecencyCols.length > 0 ? `${recencyExpr} DESC` : 'rowid DESC';
      const sql = `SELECT ${selectCols.join(', ')} FROM threads WHERE ${whereParts.join(' AND ')} ORDER BY ${orderCol} LIMIT 40`;
      return db.prepare(sql).all() as Array<Record<string, unknown>>;
    },
    {
      deadlineMs,
      nowMs: ctx.nowMs,
      maxCopyBytes: DEFAULT_SQLITE_MAX_COPY_BYTES,
      tmpdir: ctx.tmpdir,
      codexHome,
    },
  );
  if (rows === null) return [];

  const sessions: DiscoveredCodexSession[] = [];
  for (const row of rows) {
    const threadId = nonEmptyStr(row.id);
    if (threadId === undefined) continue;
    const rawRollout = nonEmptyStr(row.rollout_path);
    const safeRollout =
      rawRollout !== undefined ? resolveSafeCodexReadPath(codexHome, rawRollout, { platform: ctx.platform }) : null;
    const rawTitle = nonEmptyStr(row.name) ?? nonEmptyStr(row.title) ?? null;
    const rawTs = typeof row.recency_ts === 'number' && Number.isFinite(row.recency_ts) ? row.recency_ts : 0;
    const updatedAtMs = rawTs > 0 && rawTs < 1_000_000_000_000 ? rawTs * 1000 : rawTs;
    const rawCreated = typeof row.created_at === 'number' && Number.isFinite(row.created_at) ? row.created_at : 0;
    const createdAtMs = rawCreated > 0 ? (rawCreated < 1_000_000_000_000 ? rawCreated * 1000 : rawCreated) : null;
    const rawThreadSource = typeof row.thread_source === 'string' ? row.thread_source.toLowerCase() : '';
    const rawSource = typeof row.source === 'string' ? row.source.toLowerCase() : '';
    const isSubagent =
      rawThreadSource.includes('subagent') ||
      rawSource.includes('subagent') ||
      nonEmptyStr(row.agent_path) !== undefined ||
      nonEmptyStr(row.attached_thread_parent_id) !== undefined;
    sessions.push({
      threadId,
      rolloutPath: safeRollout,
      cwd: nonEmptyStr(row.cwd) ?? null,
      title: rawTitle !== null ? truncatePlainChars(rawTitle, 80) : null,
      model: nonEmptyStr(row.model) ?? null,
      reasoningEffort: nonEmptyStr(row.reasoning_effort) ?? null,
      approvalPolicy: normalizeApprovalPolicy(row.approval_mode),
      sandboxPolicy: normalizeSandboxPolicy(row.sandbox_policy),
      createdAtMs,
      updatedAtMs,
      isLocked: lockIds.has(threadId),
      isSubagent,
    });
  }
  return sessions;
}

function readRolloutHeaderMeta(safeRolloutPath: string, platform: NodeJS.Platform): RolloutHeaderMeta {
  const slice = readRegularFileRangeSync(safeRolloutPath, 0, ROLLOUT_HEADER_BYTES, { platform });
  if (slice === null) return { threadId: null, cwd: null, createdAtMs: null, isSubagent: false };
  const text = slice.buffer.toString('utf8');
  let threadId: string | null = null;
  let cwd: string | null = null;
  let createdAtMs: number | null = null;
  let isSubagent = false;
  for (const line of text.split(/\r?\n/).slice(0, 12)) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isPlainObject(parsed)) continue;
      const topTs = parseIsoTimestampMs(parsed.timestamp);
      if (topTs !== null && createdAtMs === null) createdAtMs = topTs;
      const payload = isPlainObject(parsed.payload) ? parsed.payload : parsed;
      if (parsed.type === 'session_meta') {
        threadId = nonEmptyStr(payload.id) ?? nonEmptyStr(payload.session_id) ?? threadId;
        cwd = nonEmptyStr(payload.cwd) ?? cwd;
        const metaTs = parseIsoTimestampMs(payload.timestamp) ?? topTs;
        if (metaTs !== null) createdAtMs = metaTs;
        if (nonEmptyStr(payload.parent_thread_id) !== undefined || nonEmptyStr(payload.agent_path) !== undefined) {
          isSubagent = true;
        }
      } else if (parsed.type === 'turn_context' && cwd === null) {
        cwd = nonEmptyStr(payload.cwd) ?? cwd;
      }
    } catch {
      // Truncated trailing line inside header chunk.
    }
  }
  return { threadId, cwd, createdAtMs, isSubagent };
}

function scanRolloutDirectorySessions(
  codexHome: string,
  lockIds: ReadonlySet<string>,
  platform: NodeJS.Platform,
  limit: number = 30,
): DiscoveredCodexSession[] {
  const sessionsDir = path.join(codexHome, 'sessions');
  const rawFiles: Array<{ abs: string; mtimeMs: number }> = [];
  let scanned = 0;

  const listDescDirs = (dir: string): string[] => {
    const names: string[] = [];
    streamDirEntriesBounded(dir, MAX_DIR_ENTRIES, (d) => {
      if (!d.isSymbolicLink() && d.isDirectory()) names.push(String(d.name));
    });
    return names.sort().reverse();
  };

  for (const year of listDescDirs(sessionsDir).slice(0, 2)) {
    for (const month of listDescDirs(path.join(sessionsDir, year)).slice(0, 3)) {
      for (const day of listDescDirs(path.join(sessionsDir, year, month)).slice(0, 14)) {
        const dayDir = path.join(sessionsDir, year, month, day);
        streamDirEntriesBounded(dayDir, MAX_DIR_ENTRIES - scanned, (entry) => {
          scanned += 1;
          if (entry.isSymbolicLink() || !entry.isFile()) return;
          const name = String(entry.name);
          if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) return;
          const abs = path.join(dayDir, name);
          const st = lstatIfPresentSync(abs);
          if (st !== null && !st.isSymbolicLink() && st.isFile()) {
            rawFiles.push({ abs, mtimeMs: st.mtimeMs });
          }
        });
        if (scanned >= MAX_DIR_ENTRIES) break;
      }
      if (scanned >= MAX_DIR_ENTRIES) break;
    }
    if (scanned >= MAX_DIR_ENTRIES) break;
  }

  rawFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out: DiscoveredCodexSession[] = [];
  for (const item of rawFiles.slice(0, limit)) {
    const safePath = resolveSafeCodexReadPath(codexHome, item.abs, { platform });
    if (safePath === null) continue;
    const meta = readRolloutHeaderMeta(safePath, platform);
    const idFromFile = path.basename(safePath, '.jsonl').replace(/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/, '');
    const threadId = meta.threadId ?? idFromFile;
    out.push({
      threadId,
      rolloutPath: safePath,
      cwd: meta.cwd,
      title: null,
      model: null,
      reasoningEffort: null,
      approvalPolicy: null,
      sandboxPolicy: null,
      createdAtMs: meta.createdAtMs,
      updatedAtMs: item.mtimeMs,
      isLocked: lockIds.has(threadId),
      isSubagent: meta.isSubagent,
    });
  }
  return out;
}

export function listRecentCodexSessions(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'tmpdir' | 'nowMs'>,
  options: { readonly includeSqliteFallback?: boolean } = {},
): DiscoveredCodexSession[] {
  const codexHome = resolveCodexHome(ctx);
  const lockIds = readActiveLockIds(codexHome);
  const byId = new Map<string, DiscoveredCodexSession>();

  for (const s of scanRolloutDirectorySessions(codexHome, lockIds, ctx.platform)) {
    byId.set(s.threadId, s);
  }
  if (options.includeSqliteFallback !== false) {
    for (const s of queryStateSqliteSessions(codexHome, lockIds, ctx)) {
      const existing = byId.get(s.threadId);
      if (!existing) {
        byId.set(s.threadId, s);
      } else {
        byId.set(s.threadId, {
          ...existing,
          rolloutPath: existing.rolloutPath ?? s.rolloutPath,
          cwd: existing.cwd ?? s.cwd,
          title: existing.title ?? s.title,
          model: existing.model ?? s.model,
          reasoningEffort: existing.reasoningEffort ?? s.reasoningEffort,
          approvalPolicy: existing.approvalPolicy ?? s.approvalPolicy,
          sandboxPolicy: existing.sandboxPolicy ?? s.sandboxPolicy,
          createdAtMs: existing.createdAtMs ?? s.createdAtMs,
          updatedAtMs: Math.max(existing.updatedAtMs, s.updatedAtMs),
          isSubagent: existing.isSubagent || s.isSubagent,
        });
      }
    }
  }

  return [...byId.values()]
    .filter((s) => !s.isSubagent)
    .sort((a, b) => {
      if (a.isLocked !== b.isLocked) return a.isLocked ? -1 : 1;
      const updatedDelta = b.updatedAtMs - a.updatedAtMs;
      if (updatedDelta !== 0) return updatedDelta;
      return (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0);
    });
}

function matchesTargetCwd(
  sessionCwd: string | null,
  targetCanonical: string,
  repoRoot: string | null,
  platform: NodeJS.Platform,
): 'exact' | 'ancestor' | 'none' {
  if (sessionCwd === null) return 'none';
  const sessCanonical = realpathExistingPrefixSync(sessionCwd);
  if (toComparePath(sessCanonical, platform) === toComparePath(targetCanonical, platform)) return 'exact';
  if (isSameOrDescendantPath(sessCanonical, targetCanonical, platform)) return 'ancestor';
  if (repoRoot !== null && toComparePath(sessCanonical, platform) === toComparePath(repoRoot, platform)) {
    return 'ancestor';
  }
  return 'none';
}

export function resolveTargetCodexSession(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'tmpdir' | 'cwd' | 'nowMs'>,
  options: {
    readonly explicitThreadId?: string;
    readonly targetCwd?: string;
    readonly includeSqliteFallback?: boolean;
  } = {},
): SessionResolutionResult {
  const candidates = listRecentCodexSessions(ctx, { includeSqliteFallback: options.includeSqliteFallback });
  const explicitId = nonEmptyStr(options.explicitThreadId) ?? nonEmptyStr(ctx.env.CODEX_HUD_THREAD_ID);

  if (explicitId !== undefined) {
    const matches = candidates.filter((c) => c.threadId.startsWith(explicitId));
    const exact = matches.find((c) => c.threadId === explicitId);
    const selected = exact ?? matches[0] ?? null;
    const isAmbiguous = exact === undefined && matches.length > 1;
    const namedThreadId = isAmbiguous ? null : (selected?.threadId ?? explicitId);
    return { selected, namedThreadId, sameCwdCount: 1, candidates };
  }

  const paneHint = nonEmptyStr(ctx.env.TMUX_PANE);
  if (paneHint !== undefined) {
    const hookStates = findRecentHookStates(ctx);
    const paneMatch = hookStates.find((h) => h.paneHint === paneHint);
    if (paneMatch !== undefined) {
      const match = candidates.find((c) => c.threadId === paneMatch.sessionId);
      if (match !== undefined) {
        return { selected: match, namedThreadId: match.threadId, sameCwdCount: 1, candidates };
      }
    }
  }

  const targetCwd = nonEmptyStr(options.targetCwd) ?? ctx.cwd;
  const targetCanonical = realpathExistingPrefixSync(targetCwd);
  const repoRoot = resolveGitRepoRoot(targetCanonical, ctx);
  const nowMs = ctx.nowMs();

  const exactMatches = candidates.filter(
    (c) => matchesTargetCwd(c.cwd, targetCanonical, repoRoot, ctx.platform) === 'exact',
  );
  const pool =
    exactMatches.length > 0
      ? exactMatches
      : candidates.filter((c) => matchesTargetCwd(c.cwd, targetCanonical, repoRoot, ctx.platform) === 'ancestor');

  if (pool.length === 0) {
    return { selected: candidates[0] ?? null, namedThreadId: null, sameCwdCount: 1, candidates };
  }

  const activeInCwd = pool.filter((c) => c.isLocked || nowMs - c.updatedAtMs <= ACTIVE_RECENCY_WINDOW_MS);
  const sameCwdCount = Math.max(1, activeInCwd.length);
  return {
    selected: activeInCwd[0] ?? pool[0] ?? null,
    namedThreadId: null,
    sameCwdCount,
    candidates,
  };
}
