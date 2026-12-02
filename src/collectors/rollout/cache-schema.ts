import { isFiniteNum, isPlainObject, isSafeObjectKey, nonEmptyStr } from '../../domain/guards.ts';
import type {
  ActivityItemStatus,
  AgentRunState,
  RawAgentEvent,
  RawMcpEvent,
  RawQuotaWindow,
  RawRateLimits,
  RawRequestUsageSample,
  RawSkillEvent,
  RawTokenTotals,
  RawToolEvent,
} from '../../domain/session-state.ts';
import { ROLLOUT_PARSER_REV, type OpenToolCall, type RolloutAccumulator } from './types.ts';

const VALID_RUN_STATES: ReadonlySet<string> = new Set(['starting', 'ready', 'working', 'waiting', 'thinking', 'idle']);
const VALID_ACTIVITY_STATUSES: ReadonlySet<string> = new Set(['running', 'completed', 'failed', 'interrupted']);

function nullableStr(val: unknown): string | null | undefined {
  if (val === null) return null;
  return typeof val === 'string' ? val : undefined;
}

function nullableFiniteNum(val: unknown): number | null | undefined {
  if (val === null) return null;
  return isFiniteNum(val) ? val : undefined;
}

function parseCachedQuotaWindow(val: unknown): RawQuotaWindow | null | undefined {
  if (val === null) return null;
  if (!isPlainObject(val) || !isFiniteNum(val.usedPercent)) return undefined;
  const windowMinutes = nullableFiniteNum(val.windowMinutes);
  const resetsAtSec = nullableFiniteNum(val.resetsAtSec);
  if (windowMinutes === undefined || resetsAtSec === undefined) return undefined;
  return { usedPercent: val.usedPercent, windowMinutes, resetsAtSec };
}

function parseCachedRateLimits(val: unknown): RawRateLimits | null | undefined {
  if (val === null) return null;
  if (!isPlainObject(val) || typeof val.limitId !== 'string' || typeof val.isCrossSessionFallback !== 'boolean') {
    return undefined;
  }
  const primary = parseCachedQuotaWindow(val.primary);
  const secondary = parseCachedQuotaWindow(val.secondary);
  const observedAtMs = nullableFiniteNum(val.observedAtMs);
  if (primary === undefined || secondary === undefined || observedAtMs === undefined) return undefined;
  return {
    limitId: val.limitId,
    primary,
    secondary,
    observedAtMs,
    isCrossSessionFallback: val.isCrossSessionFallback,
  };
}

function parseCachedTokenTotals(val: unknown): RawTokenTotals | null | undefined {
  if (val === null) return null;
  if (
    !isPlainObject(val) ||
    !isFiniteNum(val.inputTokens) ||
    !isFiniteNum(val.cachedInputTokens) ||
    !isFiniteNum(val.cacheWriteInputTokens) ||
    !isFiniteNum(val.outputTokens) ||
    !isFiniteNum(val.reasoningOutputTokens) ||
    !isFiniteNum(val.totalTokens)
  ) {
    return undefined;
  }
  return {
    inputTokens: val.inputTokens,
    cachedInputTokens: val.cachedInputTokens,
    cacheWriteInputTokens: val.cacheWriteInputTokens,
    outputTokens: val.outputTokens,
    reasoningOutputTokens: val.reasoningOutputTokens,
    totalTokens: val.totalTokens,
  };
}

function parseCachedRequestSample(val: unknown): RawRequestUsageSample | null | undefined {
  if (val === null) return null;
  if (
    !isPlainObject(val) ||
    !isFiniteNum(val.inputTokens) ||
    !isFiniteNum(val.cachedInputTokens) ||
    typeof val.compactedSincePrev !== 'boolean'
  ) {
    return undefined;
  }
  const timestampMs = nullableFiniteNum(val.timestampMs);
  const model = nullableStr(val.model);
  if (timestampMs === undefined || model === undefined) return undefined;
  return {
    inputTokens: val.inputTokens,
    cachedInputTokens: val.cachedInputTokens,
    timestampMs,
    model,
    compactedSincePrev: val.compactedSincePrev,
  };
}

function parseCachedCollections(
  raw: Record<string, unknown>,
): Pick<
  RolloutAccumulator,
  'openCalls' | 'completedTools' | 'completedMcps' | 'skills' | 'agents' | 'loadedMcpServers' | 'loadedSkills'
> | null {
  if (
    !isPlainObject(raw.openCalls) ||
    !Array.isArray(raw.completedTools) ||
    !Array.isArray(raw.completedMcps) ||
    !isPlainObject(raw.skills) ||
    !isPlainObject(raw.agents) ||
    !Array.isArray(raw.loadedMcpServers) ||
    !Array.isArray(raw.loadedSkills)
  ) {
    return null;
  }
  const openCalls: Record<string, OpenToolCall> = Object.create(null) as Record<string, OpenToolCall>;
  for (const [k, v] of Object.entries(raw.openCalls)) {
    if (!isSafeObjectKey(k)) continue;
    if (
      !isPlainObject(v) ||
      typeof v.id !== 'string' ||
      (v.kind !== 'tool' && v.kind !== 'mcp') ||
      typeof v.name !== 'string' ||
      !isFiniteNum(v.startedAtMs)
    ) {
      return null;
    }
    const server = nullableStr(v.server);
    if (server === undefined) return null;
    openCalls[k] = { id: v.id, kind: v.kind, name: v.name, server, startedAtMs: v.startedAtMs };
  }
  const completedTools: RawToolEvent[] = [];
  for (const item of raw.completedTools) {
    if (
      !isPlainObject(item) ||
      typeof item.id !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.status !== 'string' ||
      !VALID_ACTIVITY_STATUSES.has(item.status)
    ) {
      return null;
    }
    const target = nullableStr(item.target);
    const startedAtMs = nullableFiniteNum(item.startedAtMs);
    const completedAtMs = nullableFiniteNum(item.completedAtMs);
    const durationMs = nullableFiniteNum(item.durationMs);
    if (target === undefined || startedAtMs === undefined || completedAtMs === undefined || durationMs === undefined) {
      return null;
    }
    completedTools.push({
      id: item.id,
      name: item.name,
      target,
      status: item.status as ActivityItemStatus,
      startedAtMs,
      completedAtMs,
      durationMs,
    });
  }
  const completedMcps: RawMcpEvent[] = [];
  for (const item of raw.completedMcps) {
    if (
      !isPlainObject(item) ||
      typeof item.id !== 'string' ||
      typeof item.server !== 'string' ||
      typeof item.tool !== 'string' ||
      typeof item.status !== 'string' ||
      !VALID_ACTIVITY_STATUSES.has(item.status)
    ) {
      return null;
    }
    const startedAtMs = nullableFiniteNum(item.startedAtMs);
    const completedAtMs = nullableFiniteNum(item.completedAtMs);
    const durationMs = nullableFiniteNum(item.durationMs);
    if (startedAtMs === undefined || completedAtMs === undefined || durationMs === undefined) return null;
    completedMcps.push({
      id: item.id,
      server: item.server,
      tool: item.tool,
      status: item.status as ActivityItemStatus,
      startedAtMs,
      completedAtMs,
      durationMs,
    });
  }
  const skills: Record<string, RawSkillEvent> = Object.create(null) as Record<string, RawSkillEvent>;
  for (const [k, v] of Object.entries(raw.skills)) {
    if (!isSafeObjectKey(k)) continue;
    if (
      !isPlainObject(v) ||
      typeof v.name !== 'string' ||
      (v.source !== 'explicit' && v.source !== 'implicit') ||
      !isFiniteNum(v.invokedCount)
    ) {
      return null;
    }
    const lastUsedAtMs = nullableFiniteNum(v.lastUsedAtMs);
    if (lastUsedAtMs === undefined) return null;
    skills[k] = { name: v.name, source: v.source, invokedCount: v.invokedCount, lastUsedAtMs };
  }
  const agents: Record<string, RawAgentEvent> = Object.create(null) as Record<string, RawAgentEvent>;
  for (const [k, v] of Object.entries(raw.agents)) {
    if (!isSafeObjectKey(k)) continue;
    if (
      !isPlainObject(v) ||
      typeof v.threadId !== 'string' ||
      typeof v.name !== 'string' ||
      typeof v.status !== 'string' ||
      !VALID_ACTIVITY_STATUSES.has(v.status)
    ) {
      return null;
    }
    const role = nullableStr(v.role);
    const model = nullableStr(v.model);
    const reasoningEffort = nullableStr(v.reasoningEffort);
    const updatedAtMs = nullableFiniteNum(v.updatedAtMs);
    if (role === undefined || model === undefined || reasoningEffort === undefined || updatedAtMs === undefined) {
      return null;
    }
    agents[k] = {
      threadId: v.threadId,
      name: v.name,
      role,
      model,
      reasoningEffort,
      status: v.status as ActivityItemStatus,
      updatedAtMs,
    };
  }
  const loadedMcpServers: string[] = [];
  for (const entry of raw.loadedMcpServers) {
    if (typeof entry !== 'string') return null;
    loadedMcpServers.push(entry);
  }
  const loadedSkills: string[] = [];
  for (const entry of raw.loadedSkills) {
    if (typeof entry !== 'string') return null;
    loadedSkills.push(entry);
  }
  return { openCalls, completedTools, completedMcps, skills, agents, loadedMcpServers, loadedSkills };
}

export function parseCachedRolloutAccumulator(raw: unknown): RolloutAccumulator | null {
  if (
    !isPlainObject(raw) ||
    raw.v !== 1 ||
    raw.parserRev !== ROLLOUT_PARSER_REV ||
    !Number.isSafeInteger(raw.offset) ||
    (raw.offset as number) < 0 ||
    nonEmptyStr(raw.prefixHash) === undefined ||
    typeof raw.runState !== 'string' ||
    !VALID_RUN_STATES.has(raw.runState) ||
    !Number.isSafeInteger(raw.compactionCount) ||
    (raw.compactionCount as number) < 0 ||
    typeof raw.pendingCompactionSentinel !== 'boolean' ||
    typeof raw.compactedSinceLastNonZero !== 'boolean'
  ) {
    return null;
  }

  const threadId = nullableStr(raw.threadId);
  const cwd = nullableStr(raw.cwd);
  const cliVersion = nullableStr(raw.cliVersion);
  const model = nullableStr(raw.model);
  const reasoningEffort = nullableStr(raw.reasoningEffort);
  const serviceTier = nullableStr(raw.serviceTier);
  const approvalPolicy = nullableStr(raw.approvalPolicy);
  const sandboxPolicy = nullableStr(raw.sandboxPolicy);
  const collaborationMode = nullableStr(raw.collaborationMode);
  const contextUsedTokens = nullableFiniteNum(raw.contextUsedTokens);
  const effectiveContextWindow = nullableFiniteNum(raw.effectiveContextWindow);
  const lastTurnTtftMs = nullableFiniteNum(raw.lastTurnTtftMs);
  const decodeTokensPerSec = nullableFiniteNum(raw.decodeTokensPerSec);
  const decodeSampleTokens = nullableFiniteNum(raw.decodeSampleTokens);
  const decodeSampleMs = nullableFiniteNum(raw.decodeSampleMs);
  const sessionStartedAtMs = raw.sessionStartedAtMs === undefined ? null : nullableFiniteNum(raw.sessionStartedAtMs);
  const updatedAtMs = nullableFiniteNum(raw.updatedAtMs);
  const tokenTotals = parseCachedTokenTotals(raw.tokenTotals);
  const latestRequestUsage = parseCachedRequestSample(raw.latestRequestUsage);
  const previousRequestUsage = parseCachedRequestSample(raw.previousRequestUsage);
  const rateLimits = parseCachedRateLimits(raw.rateLimits);
  const collections = parseCachedCollections(raw);

  if (
    threadId === undefined ||
    cwd === undefined ||
    cliVersion === undefined ||
    model === undefined ||
    reasoningEffort === undefined ||
    serviceTier === undefined ||
    approvalPolicy === undefined ||
    sandboxPolicy === undefined ||
    collaborationMode === undefined ||
    contextUsedTokens === undefined ||
    effectiveContextWindow === undefined ||
    lastTurnTtftMs === undefined ||
    decodeTokensPerSec === undefined ||
    decodeSampleTokens === undefined ||
    decodeSampleMs === undefined ||
    sessionStartedAtMs === undefined ||
    updatedAtMs === undefined ||
    tokenTotals === undefined ||
    latestRequestUsage === undefined ||
    previousRequestUsage === undefined ||
    rateLimits === undefined ||
    collections === null
  ) {
    return null;
  }

  return {
    v: 1,
    parserRev: ROLLOUT_PARSER_REV,
    offset: raw.offset as number,
    prefixHash: raw.prefixHash as string,
    threadId,
    cwd,
    cliVersion,
    runState: raw.runState as AgentRunState,
    model,
    reasoningEffort,
    serviceTier,
    approvalPolicy,
    sandboxPolicy,
    collaborationMode,
    contextUsedTokens,
    effectiveContextWindow,
    compactionCount: raw.compactionCount as number,
    pendingCompactionSentinel: raw.pendingCompactionSentinel,
    compactedSinceLastNonZero: raw.compactedSinceLastNonZero,
    tokenTotals,
    latestRequestUsage,
    previousRequestUsage,
    rateLimits,
    lastTurnTtftMs,
    decodeTokensPerSec,
    decodeSampleTokens,
    decodeSampleMs,
    ...collections,
    sessionStartedAtMs,
    updatedAtMs,
  };
}
