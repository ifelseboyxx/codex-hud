import type { RawAgentRun } from './agent-progress.ts';

export type SessionSource = 'mcp' | 'passive' | 'fixture';
export type AgentRunState = 'starting' | 'ready' | 'working' | 'waiting' | 'thinking' | 'idle';
export type ActivityItemStatus = 'running' | 'completed' | 'failed' | 'interrupted';

export interface RawQuotaWindow {
  readonly usedPercent: number;
  readonly windowMinutes: number | null;
  readonly resetsAtSec: number | null;
}

export interface RawRateLimits {
  readonly limitId: string;
  readonly primary: RawQuotaWindow | null;
  readonly secondary: RawQuotaWindow | null;
  readonly observedAtMs: number | null;
  readonly isCrossSessionFallback: boolean;
}

export interface RawContextUsage {
  readonly usedTokens: number | null;
  readonly effectiveWindow: number | null;
  readonly usedPercentage: number | null;
  readonly compactionCount: number;
}

export interface RawTokenTotals {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteInputTokens: number;
  readonly outputTokens: number;
  readonly reasoningOutputTokens: number;
  readonly totalTokens: number;
}

export interface RawRequestUsageSample {
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly timestampMs: number | null;
  readonly model: string | null;
  readonly compactedSincePrev: boolean;
}

export interface RawPerformanceMetrics {
  readonly lastTurnTtftMs: number | null;
  readonly decodeTokensPerSec: number | null;
  readonly decodeSampleTokens: number | null;
  readonly decodeSampleMs: number | null;
}

export interface RawCostMetrics {
  readonly totalCostUsd: number | null;
  readonly totalCredits: number | null;
}

export interface RawGitState {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly dirty: boolean;
  readonly changedFiles?: number;
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly deleted: number;
  readonly renamed: number;
  readonly conflicted: number;
  readonly stash: number;
  readonly ahead: number;
  readonly behind: number;
  readonly diffAdded?: number;
  readonly diffDeleted?: number;
}

export interface RawToolEvent {
  readonly id: string;
  readonly name: string;
  readonly target: string | null;
  readonly status: ActivityItemStatus;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly durationMs: number | null;
}

export interface RawSkillEvent {
  readonly name: string;
  readonly source: 'explicit' | 'implicit' | 'loaded';
  readonly invokedCount: number;
  readonly lastUsedAtMs: number | null;
}

export interface RawMcpEvent {
  readonly id: string;
  readonly server: string;
  readonly tool: string;
  readonly status: ActivityItemStatus;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly durationMs: number | null;
}

export interface RawAgentEvent {
  readonly threadId: string;
  readonly name: string;
  readonly role: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly status: ActivityItemStatus;
  readonly updatedAtMs: number | null;
}

export interface RawPendingApproval {
  readonly toolName: string | null;
  readonly sinceMs: number;
}

export interface SessionState {
  readonly source: SessionSource;
  readonly cliVersion: string | null;
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly cwd: string | null;
  readonly runState: AgentRunState;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly serviceTier: string | null;
  readonly approvalPolicy: string | null;
  readonly sandboxPolicy: string | null;
  readonly collaborationMode: string | null;
  readonly sameCwdSessionCount: number;
  readonly context: RawContextUsage;
  readonly tokenTotals: RawTokenTotals | null;
  readonly latestRequestUsage: RawRequestUsageSample | null;
  readonly previousRequestUsage: RawRequestUsageSample | null;
  readonly rateLimits: RawRateLimits | null;
  readonly cost: RawCostMetrics | null;
  readonly performance: RawPerformanceMetrics;
  readonly git: RawGitState | null;
  readonly tools: readonly RawToolEvent[];
  readonly skills: readonly RawSkillEvent[];
  readonly mcps: readonly RawMcpEvent[];
  readonly agents: readonly RawAgentEvent[];
  readonly loadedMcpServers: readonly string[];
  readonly loadedSkills: readonly string[];
  readonly pendingApproval: RawPendingApproval | null;
  readonly agentRuns?: readonly RawAgentRun[];
  readonly sessionStartedAtMs: number | null;
  readonly updatedAtMs: number | null;
}

export function createEmptySessionState(source: SessionSource = 'passive'): SessionState {
  return {
    source,
    cliVersion: null,
    threadId: null,
    threadTitle: null,
    cwd: null,
    runState: 'idle',
    model: null,
    reasoningEffort: null,
    serviceTier: null,
    approvalPolicy: null,
    sandboxPolicy: null,
    collaborationMode: null,
    sameCwdSessionCount: 1,
    context: {
      usedTokens: null,
      effectiveWindow: null,
      usedPercentage: null,
      compactionCount: 0,
    },
    tokenTotals: null,
    latestRequestUsage: null,
    previousRequestUsage: null,
    rateLimits: null,
    cost: null,
    performance: {
      lastTurnTtftMs: null,
      decodeTokensPerSec: null,
      decodeSampleTokens: null,
      decodeSampleMs: null,
    },
    git: null,
    tools: [],
    skills: [],
    mcps: [],
    agents: [],
    loadedMcpServers: [],
    loadedSkills: [],
    pendingApproval: null,
    sessionStartedAtMs: null,
    updatedAtMs: null,
  };
}
