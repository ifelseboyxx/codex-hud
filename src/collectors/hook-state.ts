import { createHash } from 'node:crypto';
import { type Dirent, readdirSync } from 'node:fs';
import path from 'node:path';

import { isFiniteNum, isPlainObject, nonEmptyStr } from '../domain/guards.ts';
import {
  HOOK_STATE_PREFIX,
  isOwnedHudCacheFilename,
  isOwnedTempFilename,
  ROLLOUT_CACHE_PREFIX,
  SNAPSHOT_MD_PREFIX,
} from '../domain/path-policy.ts';
import type { AgentRunState, RawPendingApproval } from '../domain/session-state.ts';
import { sanitizeTerminalLabel, truncatePlainChars } from '../domain/text.ts';
import {
  lstatIfPresentSync,
  readRegularJsonBoundedSync,
  removeHudCacheFile,
  writeHudCacheFile,
} from '../platform/atomic-fs.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { resolveCodexHome, resolveHudHome } from '../platform/runtime-context.ts';

const HOOK_EVENT_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_FILE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_TEMP_TTL_MS = 60 * 60 * 1000;
const MAX_HOOK_STATE_BYTES = 32 * 1024;
const MAX_SUBAGENTS = 32;

export interface PersistedHookState {
  readonly v: 1;
  readonly sessionId: string;
  readonly cwd: string | null;
  readonly model: string | null;
  readonly runState: AgentRunState;
  readonly activeTool: { readonly name: string; readonly sinceMs: number } | null;
  readonly pendingApproval: RawPendingApproval | null;
  readonly activeSubagents: Readonly<Record<string, { readonly role: string | null; readonly sinceMs: number }>>;
  readonly paneHint: string | null;
  readonly updatedAtMs: number;
}

export interface HookIngestPayload {
  readonly session_id?: unknown;
  readonly hook_event_name?: unknown;
  readonly cwd?: unknown;
  readonly model?: unknown;
  readonly tool_name?: unknown;
  readonly agent_id?: unknown;
  readonly agent_type?: unknown;
}

function hashSessionId(sessionId: string): string {
  return createHash('sha256').update(sessionId).digest('hex').slice(0, 16);
}

function getHookStatePath(hudCacheDir: string, sessionId: string): string {
  return path.join(hudCacheDir, `${HOOK_STATE_PREFIX}${hashSessionId(sessionId)}.json`);
}

function parsePersistedHookState(raw: unknown): PersistedHookState | null {
  if (!isPlainObject(raw) || raw.v !== 1) return null;
  const sessionId = nonEmptyStr(raw.sessionId);
  if (sessionId === undefined || !isFiniteNum(raw.updatedAtMs)) return null;
  const rawRunState = nonEmptyStr(raw.runState);
  const runState: AgentRunState =
    rawRunState === 'starting' ||
    rawRunState === 'ready' ||
    rawRunState === 'working' ||
    rawRunState === 'waiting' ||
    rawRunState === 'thinking' ||
    rawRunState === 'idle'
      ? rawRunState
      : 'idle';

  let activeTool: PersistedHookState['activeTool'] = null;
  if (isPlainObject(raw.activeTool) && typeof raw.activeTool.name === 'string' && isFiniteNum(raw.activeTool.sinceMs)) {
    activeTool = { name: truncatePlainChars(raw.activeTool.name, 40), sinceMs: raw.activeTool.sinceMs };
  }

  let pendingApproval: RawPendingApproval | null = null;
  if (isPlainObject(raw.pendingApproval) && isFiniteNum(raw.pendingApproval.sinceMs)) {
    pendingApproval = {
      toolName:
        typeof raw.pendingApproval.toolName === 'string' ? truncatePlainChars(raw.pendingApproval.toolName, 40) : null,
      sinceMs: raw.pendingApproval.sinceMs,
    };
  }

  const activeSubagents: Record<string, { readonly role: string | null; readonly sinceMs: number }> = {};
  if (isPlainObject(raw.activeSubagents)) {
    let count = 0;
    for (const [id, entry] of Object.entries(raw.activeSubagents)) {
      if (count >= MAX_SUBAGENTS) break;
      if (isPlainObject(entry) && isFiniteNum(entry.sinceMs)) {
        activeSubagents[truncatePlainChars(id, 64)] = {
          role: typeof entry.role === 'string' ? truncatePlainChars(entry.role, 24) : null,
          sinceMs: entry.sinceMs,
        };
        count += 1;
      }
    }
  }

  return {
    v: 1,
    sessionId,
    cwd: typeof raw.cwd === 'string' ? sanitizeTerminalLabel(raw.cwd) : null,
    model: typeof raw.model === 'string' ? truncatePlainChars(raw.model, 48) : null,
    runState,
    activeTool,
    pendingApproval,
    activeSubagents,
    paneHint: typeof raw.paneHint === 'string' ? truncatePlainChars(raw.paneHint, 48) : null,
    updatedAtMs: raw.updatedAtMs,
  };
}

export function readHookStateForSession(
  sessionId: string,
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'nowMs'>,
): PersistedHookState | null {
  const cleanId = nonEmptyStr(sessionId);
  if (cleanId === undefined) return null;
  const { cacheDir } = resolveHudHome(ctx);
  const filePath = getHookStatePath(cacheDir, cleanId);
  const raw = readRegularJsonBoundedSync(filePath, MAX_HOOK_STATE_BYTES, {
    requirePrivateMode: true,
    platform: ctx.platform,
  });
  const parsed = parsePersistedHookState(raw);
  if (parsed === null) return null;
  if (ctx.nowMs() - parsed.updatedAtMs > HOOK_EVENT_TTL_MS) return null;
  return parsed;
}

export function findRecentHookStates(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'nowMs'>,
): PersistedHookState[] {
  const { cacheDir } = resolveHudHome(ctx);
  const nowMs = ctx.nowMs();
  let entries: Dirent[];
  try {
    entries = readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const states: PersistedHookState[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const name = String(entry.name);
    if (!name.startsWith(HOOK_STATE_PREFIX) || !name.endsWith('.json')) continue;
    const raw = readRegularJsonBoundedSync(path.join(cacheDir, name), MAX_HOOK_STATE_BYTES, {
      requirePrivateMode: true,
      platform: ctx.platform,
    });
    const parsed = parsePersistedHookState(raw);
    if (parsed !== null && nowMs - parsed.updatedAtMs <= HOOK_EVENT_TTL_MS) {
      states.push(parsed);
    }
  }
  return states.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function recordHookEventPayload(
  payload: HookIngestPayload,
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'nowMs'>,
): PersistedHookState | null {
  const sessionId = nonEmptyStr(payload.session_id);
  const eventName = nonEmptyStr(payload.hook_event_name);
  if (sessionId === undefined || eventName === undefined) return null;

  const nowMs = ctx.nowMs();
  const codexHome = resolveCodexHome(ctx);
  const { cacheDir } = resolveHudHome(ctx);
  const prev = readHookStateForSession(sessionId, ctx);

  const cwd = nonEmptyStr(payload.cwd) !== undefined ? sanitizeTerminalLabel(String(payload.cwd)) : (prev?.cwd ?? null);
  const model =
    nonEmptyStr(payload.model) !== undefined ? truncatePlainChars(String(payload.model), 48) : (prev?.model ?? null);
  const toolName =
    nonEmptyStr(payload.tool_name) !== undefined ? truncatePlainChars(String(payload.tool_name), 40) : null;
  const paneHint = nonEmptyStr(ctx.env.TMUX_PANE) ?? prev?.paneHint ?? null;

  let runState: AgentRunState = prev?.runState ?? 'ready';
  let activeTool = prev?.activeTool ?? null;
  let pendingApproval = prev?.pendingApproval ?? null;
  const activeSubagents: Record<string, { readonly role: string | null; readonly sinceMs: number }> = {
    ...prev?.activeSubagents,
  };

  if (eventName === 'SessionStart') {
    runState = 'ready';
    activeTool = null;
    pendingApproval = null;
  } else if (eventName === 'PreToolUse') {
    runState = 'working';
    activeTool = toolName !== null ? { name: toolName, sinceMs: nowMs } : activeTool;
  } else if (eventName === 'PostToolUse') {
    runState = 'working';
    activeTool = null;
    pendingApproval = null;
  } else if (eventName === 'PermissionRequest') {
    runState = 'waiting';
    pendingApproval = { toolName, sinceMs: nowMs };
  } else if (eventName === 'SubagentStart') {
    const aid = nonEmptyStr(payload.agent_id);
    if (aid !== undefined && Object.keys(activeSubagents).length < MAX_SUBAGENTS) {
      const role = nonEmptyStr(payload.agent_type);
      activeSubagents[truncatePlainChars(aid, 64)] = {
        role: role !== undefined ? truncatePlainChars(role, 24) : null,
        sinceMs: nowMs,
      };
    }
  } else if (eventName === 'SubagentStop') {
    const aid = nonEmptyStr(payload.agent_id);
    if (aid !== undefined) delete activeSubagents[truncatePlainChars(aid, 64)];
  } else if (eventName === 'Stop' || eventName === 'Interrupt') {
    runState = 'ready';
    activeTool = null;
    pendingApproval = null;
  } else if (eventName === 'SessionEnd') {
    runState = 'idle';
    activeTool = null;
    pendingApproval = null;
    for (const k of Object.keys(activeSubagents)) delete activeSubagents[k];
  }

  const next: PersistedHookState = {
    v: 1,
    sessionId,
    cwd,
    model,
    runState,
    activeTool,
    pendingApproval,
    activeSubagents,
    paneHint,
    updatedAtMs: nowMs,
  };

  writeHudCacheFile(getHookStatePath(cacheDir, sessionId), JSON.stringify(next), {
    codexHome,
    hudRoot: cacheDir,
    platform: ctx.platform,
    maxBytes: MAX_HOOK_STATE_BYTES,
  });
  return next;
}

export function sweepHudCacheFiles(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'nowMs'>,
  options: { readonly removeAll?: boolean } = {},
): number {
  const codexHome = resolveCodexHome(ctx);
  const { cacheDir } = resolveHudHome(ctx);
  const nowMs = ctx.nowMs();
  let entries: Dirent[];
  try {
    entries = readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const name = String(entry.name);
    if (!isOwnedHudCacheFilename(name)) continue;
    const abs = path.join(cacheDir, name);
    const st = lstatIfPresentSync(abs);
    if (st === null || st.isSymbolicLink() || !st.isFile()) continue;
    const ageMs = nowMs - st.mtimeMs;
    const expired =
      options.removeAll === true ||
      (isOwnedTempFilename(name) && ageMs > STALE_TEMP_TTL_MS) ||
      (name.startsWith(HOOK_STATE_PREFIX) && ageMs > HOOK_EVENT_TTL_MS) ||
      ((name.startsWith(ROLLOUT_CACHE_PREFIX) || name.startsWith(SNAPSHOT_MD_PREFIX)) && ageMs > CACHE_FILE_TTL_MS);
    if (expired && removeHudCacheFile(abs, { codexHome, hudRoot: cacheDir, platform: ctx.platform })) {
      removed += 1;
    }
  }
  return removed;
}
