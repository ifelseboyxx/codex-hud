import { isFiniteNum, isPlainObject } from '../../domain/guards.ts';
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
import { sanitizeTerminalLabel, truncatePlainChars } from '../../domain/text.ts';

export interface OpenToolCall {
  readonly id: string;
  readonly kind: 'tool' | 'mcp';
  readonly name: string;
  readonly server: string | null;
  readonly startedAtMs: number;
}

export const ROLLOUT_PARSER_REV: number = 3;

export interface RolloutAccumulator {
  v: 1;
  parserRev: number;
  offset: number;
  prefixHash: string;
  threadId: string | null;
  cwd: string | null;
  cliVersion: string | null;
  runState: AgentRunState;
  model: string | null;
  reasoningEffort: string | null;
  serviceTier: string | null;
  approvalPolicy: string | null;
  sandboxPolicy: string | null;
  collaborationMode: string | null;
  contextUsedTokens: number | null;
  effectiveContextWindow: number | null;
  compactionCount: number;
  pendingCompactionSentinel: boolean;
  compactedSinceLastNonZero: boolean;
  tokenTotals: RawTokenTotals | null;
  latestRequestUsage: RawRequestUsageSample | null;
  previousRequestUsage: RawRequestUsageSample | null;
  rateLimits: RawRateLimits | null;
  lastTurnTtftMs: number | null;
  decodeTokensPerSec: number | null;
  decodeSampleTokens: number | null;
  decodeSampleMs: number | null;
  openCalls: Record<string, OpenToolCall>;
  completedTools: RawToolEvent[];
  completedMcps: RawMcpEvent[];
  skills: Record<string, RawSkillEvent>;
  agents: Record<string, RawAgentEvent>;
  loadedMcpServers: string[];
  loadedSkills: string[];
  sessionStartedAtMs: number | null;
  updatedAtMs: number | null;
}

export function createEmptyRolloutAccumulator(): RolloutAccumulator {
  return {
    v: 1,
    parserRev: ROLLOUT_PARSER_REV,
    offset: 0,
    prefixHash: '',
    threadId: null,
    cwd: null,
    cliVersion: null,
    runState: 'idle',
    model: null,
    reasoningEffort: null,
    serviceTier: null,
    approvalPolicy: null,
    sandboxPolicy: null,
    collaborationMode: null,
    contextUsedTokens: null,
    effectiveContextWindow: null,
    compactionCount: 0,
    pendingCompactionSentinel: false,
    compactedSinceLastNonZero: false,
    tokenTotals: null,
    latestRequestUsage: null,
    previousRequestUsage: null,
    rateLimits: null,
    lastTurnTtftMs: null,
    decodeTokensPerSec: null,
    decodeSampleTokens: null,
    decodeSampleMs: null,
    openCalls: Object.create(null) as Record<string, OpenToolCall>,
    completedTools: [],
    completedMcps: [],
    skills: Object.create(null) as Record<string, RawSkillEvent>,
    agents: Object.create(null) as Record<string, RawAgentEvent>,
    loadedMcpServers: [],
    loadedSkills: [],
    sessionStartedAtMs: null,
    updatedAtMs: null,
  };
}

export function parseQuotaWindowObj(raw: unknown): RawQuotaWindow | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.used_percent)) return null;
  return {
    usedPercent: raw.used_percent,
    windowMinutes: isFiniteNum(raw.window_minutes) ? raw.window_minutes : null,
    resetsAtSec: isFiniteNum(raw.resets_at) ? raw.resets_at : null,
  };
}

export function parseTokenUsageObj(raw: unknown): RawTokenTotals | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.input_tokens)) return null;
  return {
    inputTokens: Math.max(0, Math.round(raw.input_tokens)),
    cachedInputTokens: isFiniteNum(raw.cached_input_tokens) ? Math.max(0, Math.round(raw.cached_input_tokens)) : 0,
    cacheWriteInputTokens: isFiniteNum(raw.cache_write_input_tokens)
      ? Math.max(0, Math.round(raw.cache_write_input_tokens))
      : 0,
    outputTokens: isFiniteNum(raw.output_tokens) ? Math.max(0, Math.round(raw.output_tokens)) : 0,
    reasoningOutputTokens: isFiniteNum(raw.reasoning_output_tokens)
      ? Math.max(0, Math.round(raw.reasoning_output_tokens))
      : 0,
    totalTokens: isFiniteNum(raw.total_tokens) ? Math.max(0, Math.round(raw.total_tokens)) : 0,
  };
}

export function parseDurationFieldMs(
  raw: unknown,
  startedMs: number | null,
  completedMs: number | null,
): number | null {
  if (isPlainObject(raw) && isFiniteNum(raw.secs)) {
    const nanos = isFiniteNum(raw.nanos) ? raw.nanos : 0;
    return Math.max(0, Math.round(raw.secs * 1000 + nanos / 1_000_000));
  }
  if (isFiniteNum(raw)) return Math.max(0, Math.round(raw));
  if (startedMs !== null && completedMs !== null && completedMs >= startedMs) {
    return Math.round(completedMs - startedMs);
  }
  return null;
}

export function normalizeRolloutStatus(raw: unknown): ActivityItemStatus {
  if (typeof raw !== 'string') return 'completed';
  const low = raw.trim().toLowerCase();
  if (low === 'inprogress' || low === 'running' || low === 'pendinginit') return 'running';
  if (low === 'failed' || low === 'errored' || low === 'error') return 'failed';
  if (low === 'interrupted' || low === 'cancelled' || low === 'canceled' || low === 'aborted' || low === 'declined') {
    return 'interrupted';
  }
  return 'completed';
}

export function extractMcpServerFromToolKey(key: string): string | null {
  if (!key.startsWith('mcp__')) return null;
  const rest = key.slice('mcp__'.length);
  const sepMatch = /(?:__|::|[./])/.exec(rest);
  const server = (sepMatch !== null ? rest.slice(0, sepMatch.index) : rest).trim();
  return server.length > 0 ? server : null;
}

export function pushBoundedItem<T>(arr: T[], item: T, maxLen: number): void {
  arr.push(item);
  if (arr.length > maxLen) arr.splice(0, arr.length - maxLen);
}

export function addUniqueCatalogEntry(arr: string[], raw: string, maxLen: number): void {
  const clean = truncatePlainChars(raw, 48);
  if (clean.length === 0 || arr.includes(clean) || arr.length >= maxLen) return;
  arr.push(clean);
}

export function extractToolsFromAccumulator(acc: RolloutAccumulator): RawToolEvent[] {
  const running: RawToolEvent[] = [];
  for (const call of Object.values(acc.openCalls)) {
    if (call.kind !== 'tool') continue;
    running.push({
      id: call.id,
      name: sanitizeTerminalLabel(call.name),
      target: null,
      status: 'running',
      startedAtMs: call.startedAtMs || null,
      completedAtMs: null,
      durationMs: null,
    });
  }
  return [...running, ...acc.completedTools];
}

export function extractMcpsFromAccumulator(acc: RolloutAccumulator): RawMcpEvent[] {
  const running: RawMcpEvent[] = [];
  for (const call of Object.values(acc.openCalls)) {
    if (call.kind !== 'mcp' || call.server === null) continue;
    running.push({
      id: call.id,
      server: sanitizeTerminalLabel(call.server),
      tool: sanitizeTerminalLabel(call.name),
      status: 'running',
      startedAtMs: call.startedAtMs || null,
      completedAtMs: null,
      durationMs: null,
    });
  }
  return [...running, ...acc.completedMcps];
}
