import {
  type CollectSessionOptions,
  createPassiveRolloutAdapter,
  type TelemetrySource,
} from '../collectors/host-adapter.ts';
import { mergePolicyPair } from '../domain/permissions.ts';
import type { SessionState } from '../domain/session-state.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';

const MAX_ENRICHMENT_CACHE_ENTRIES = 32;

interface EnrichmentCacheEntry {
  readonly state: SessionState | null;
  readonly lastRefreshAttemptMs: number;
  /** Directory `state.agentRuns` was matched against; a thread can move to another project between refreshes. */
  readonly runsCwd: string | null;
}

function mergeMcpAndEnrichmentState(mcpState: SessionState, entry: EnrichmentCacheEntry | null): SessionState {
  const enrichment = entry?.state ?? null;
  if (entry === null || enrichment === null) return mcpState;
  const bothHaveThreadId = mcpState.threadId !== null && enrichment.threadId !== null;
  const sameThread = bothHaveThreadId && mcpState.threadId === enrichment.threadId;
  const conflictingThread = bothHaveThreadId && mcpState.threadId !== enrichment.threadId;
  const sameCwd = mcpState.cwd !== null && enrichment.cwd !== null && mcpState.cwd === enrichment.cwd;

  const isRunsProject = mcpState.cwd !== null ? mcpState.cwd === entry.runsCwd : sameThread;
  const agentRuns = isRunsProject ? enrichment.agentRuns : undefined;

  if (conflictingThread) {
    return {
      ...mcpState,
      agentRuns,
      git: sameCwd ? enrichment.git : null,
      rateLimits: mcpState.rateLimits ?? enrichment.rateLimits,
    };
  }
  if (!sameThread && !sameCwd) {
    return {
      ...mcpState,
      agentRuns,
      rateLimits: mcpState.rateLimits ?? enrichment.rateLimits,
    };
  }

  const mergedPolicies = mergePolicyPair(
    { approvalPolicy: mcpState.approvalPolicy, sandboxPolicy: mcpState.sandboxPolicy },
    { approvalPolicy: enrichment.approvalPolicy, sandboxPolicy: enrichment.sandboxPolicy },
  );
  return {
    ...mcpState,
    threadTitle: mcpState.threadTitle ?? enrichment.threadTitle,
    approvalPolicy: mergedPolicies.approvalPolicy,
    sandboxPolicy: mergedPolicies.sandboxPolicy,
    collaborationMode: mcpState.collaborationMode ?? enrichment.collaborationMode,
    context: {
      usedTokens: mcpState.context.usedTokens ?? enrichment.context.usedTokens,
      effectiveWindow: mcpState.context.effectiveWindow ?? enrichment.context.effectiveWindow,
      usedPercentage: mcpState.context.usedPercentage ?? enrichment.context.usedPercentage,
      compactionCount: Math.max(mcpState.context.compactionCount, enrichment.context.compactionCount),
    },
    tokenTotals: mcpState.tokenTotals ?? enrichment.tokenTotals,
    latestRequestUsage: enrichment.latestRequestUsage,
    previousRequestUsage: enrichment.previousRequestUsage,
    rateLimits: mcpState.rateLimits ?? enrichment.rateLimits,
    performance: enrichment.performance,
    git: enrichment.git,
    tools: enrichment.tools,
    skills: enrichment.skills,
    mcps: enrichment.mcps,
    agents: enrichment.agents,
    loadedMcpServers: enrichment.loadedMcpServers,
    loadedSkills: enrichment.loadedSkills,
    pendingApproval: enrichment.pendingApproval,
    agentRuns,
    sessionStartedAtMs: enrichment.sessionStartedAtMs ?? mcpState.sessionStartedAtMs,
  };
}

export interface McpEnrichedTelemetryAdapter extends TelemetrySource {
  readonly setHostState: (state: SessionState | null) => void;
  readonly getCachedEnrichment: (key: string) => SessionState | null;
  readonly getLastRefreshMs: (key: string) => number;
  readonly markRefreshAttempt: (key: string, nowMs: number) => void;
  readonly refreshEnrichmentNow: (ctx: RuntimeContext, key: string, options?: CollectSessionOptions) => SessionState;
  readonly refreshEnrichmentAsync: (
    ctx: RuntimeContext,
    key: string,
    options?: CollectSessionOptions,
  ) => Promise<SessionState>;
  readonly getMergedInMemory: (mcpState: SessionState | null) => SessionState | null;
}

export function createMcpEnrichedAdapter(
  baseSource: TelemetrySource = createPassiveRolloutAdapter(),
): McpEnrichedTelemetryAdapter {
  let latestHostState: SessionState | null = null;
  const cacheByKey = new Map<string, EnrichmentCacheEntry>();

  const cacheKeyFor = (state: SessionState): string => state.threadId ?? state.cwd ?? '__default__';

  const setLruEntry = (key: string, entry: EnrichmentCacheEntry): void => {
    if (cacheByKey.has(key)) {
      cacheByKey.delete(key);
    } else if (cacheByKey.size >= MAX_ENRICHMENT_CACHE_ENTRIES) {
      const oldestKey = cacheByKey.keys().next().value;
      if (oldestKey !== undefined) cacheByKey.delete(oldestKey);
    }
    cacheByKey.set(key, entry);
  };

  const touchEntry = (key: string): EnrichmentCacheEntry | null => {
    const hit = cacheByKey.get(key);
    if (hit === undefined) return null;
    cacheByKey.delete(key);
    cacheByKey.set(key, hit);
    return hit;
  };

  const storeCollected = (
    ctx: RuntimeContext,
    key: string,
    state: SessionState,
    options: CollectSessionOptions,
  ): void => {
    setLruEntry(key, { state, lastRefreshAttemptMs: ctx.nowMs(), runsCwd: options.targetCwd ?? state.cwd });
  };

  return {
    id: 'mcp-enriched',
    setHostState(state: SessionState | null): void {
      latestHostState = state;
    },
    getCachedEnrichment(key: string): SessionState | null {
      return touchEntry(key)?.state ?? null;
    },
    getLastRefreshMs(key: string): number {
      return cacheByKey.get(key)?.lastRefreshAttemptMs ?? 0;
    },
    markRefreshAttempt(key: string, nowMs: number): void {
      const existing = cacheByKey.get(key);
      setLruEntry(key, {
        state: existing?.state ?? null,
        lastRefreshAttemptMs: nowMs,
        runsCwd: existing?.runsCwd ?? null,
      });
    },
    refreshEnrichmentNow(ctx: RuntimeContext, key: string, options: CollectSessionOptions = {}): SessionState {
      const collected = baseSource.collect(ctx, { includeSqliteFallback: false, ...options });
      storeCollected(ctx, key, collected, options);
      return collected;
    },
    async refreshEnrichmentAsync(
      ctx: RuntimeContext,
      key: string,
      options: CollectSessionOptions = {},
    ): Promise<SessionState> {
      const mergedOpts: CollectSessionOptions = { includeSqliteFallback: false, ...options };
      const collected = baseSource.collectAsync
        ? await baseSource.collectAsync(ctx, mergedOpts)
        : baseSource.collect(ctx, mergedOpts);
      storeCollected(ctx, key, collected, options);
      return collected;
    },
    getMergedInMemory(mcpState: SessionState | null): SessionState | null {
      if (mcpState === null) return null;
      return mergeMcpAndEnrichmentState(mcpState, touchEntry(cacheKeyFor(mcpState)));
    },
    collect(ctx: RuntimeContext, options: CollectSessionOptions = {}): SessionState {
      const host = latestHostState;
      const key = host !== null ? cacheKeyFor(host) : (options.explicitThreadId ?? options.targetCwd ?? '__default__');
      const collected = this.refreshEnrichmentNow(ctx, key, options);
      return host !== null ? mergeMcpAndEnrichmentState(host, touchEntry(key)) : collected;
    },
  };
}
