import { mergePolicyPair } from '../domain/permissions.ts';
import type { CollectorId } from '../domain/schema.ts';
import {
  createEmptySessionState,
  type RawAgentEvent,
  type RawGitState,
  type RawToolEvent,
  type SessionState,
} from '../domain/session-state.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { resolveCodexHome, resolveHudHome } from '../platform/runtime-context.ts';
import { areNestedRealPaths } from '../platform/safe-path.ts';
import { collectAgentRuns } from './agent-progress.ts';
import { readCodexModelsCatalog, readCodexSessionIndexTitles } from './config-store.ts';
import { collectGitState, collectGitStateAsync } from './git.ts';
import { readHookStateForSession } from './hook-state.ts';
import { readRolloutTelemetry, scanLatestCrossSessionRateLimits } from './rollout/index.ts';
import { MAX_RETAINED_AGENTS } from './rollout/parser.ts';
import { resolveTargetCodexSession } from './session-resolver.ts';

export interface CollectSessionOptions {
  readonly explicitThreadId?: string;
  readonly targetCwd?: string;
  readonly requiredCollectors?: ReadonlySet<CollectorId>;
  readonly enableRolloutCache?: boolean;
  readonly includeSqliteFallback?: boolean;
  /** `project` lists the agent runs of every client and window, `session` (the default) only this session's. */
  readonly agentRunScope?: 'session' | 'project';
  readonly signal?: AbortSignal;
}

export interface TelemetrySource {
  readonly id: string;
  collect(ctx: RuntimeContext, options?: CollectSessionOptions): SessionState;
  collectAsync?(ctx: RuntimeContext, options?: CollectSessionOptions): Promise<SessionState>;
}

function isTrustedGitCwd(candidateCwd: string | null, anchorCwd: string, platform: NodeJS.Platform): boolean {
  if (candidateCwd === null || candidateCwd.trim().length === 0) return false;
  return areNestedRealPaths(candidateCwd, anchorCwd, platform);
}

function yieldEventLoopTurn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function buildPassiveSessionState(
  ctx: RuntimeContext,
  options: CollectSessionOptions,
  gitOverride?: RawGitState | null,
  hasGitOverride: boolean = false,
): { readonly state: SessionState; readonly gitCwd: string | null; readonly needsGit: boolean } {
  const required = options.requiredCollectors;
  const needs = (id: CollectorId): boolean => required === undefined || required.has(id);
  const codexHome = resolveCodexHome(ctx);
  const { cacheDir } = resolveHudHome(ctx);
  const resolution = resolveTargetCodexSession(ctx, {
    explicitThreadId: options.explicitThreadId,
    targetCwd: options.targetCwd,
    includeSqliteFallback: options.includeSqliteFallback,
  });
  const selected = resolution.selected;
  const base = createEmptySessionState('passive');

  const rolloutOpts = {
    codexHome,
    hudCacheDir: cacheDir,
    platform: ctx.platform,
    enableCache: options.enableRolloutCache,
  };

  const rollout =
    selected?.rolloutPath !== null && selected?.rolloutPath !== undefined && needs('rollout')
      ? readRolloutTelemetry(selected.rolloutPath, rolloutOpts)
      : null;

  const acc = rollout?.acc ?? null;
  const threadId = selected?.threadId ?? acc?.threadId ?? null;
  const cwd = acc?.cwd ?? selected?.cwd ?? options.targetCwd ?? ctx.cwd;
  const model = acc?.model ?? selected?.model ?? null;
  const reasoningEffort = acc?.reasoningEffort ?? selected?.reasoningEffort ?? null;

  const modelsCatalog = needs('modelsCache') ? readCodexModelsCatalog(ctx) : null;
  const effectiveWindow =
    acc?.effectiveContextWindow ?? (model !== null ? (modelsCatalog?.effectiveWindowBySlug.get(model) ?? null) : null);
  const serviceTier =
    acc?.serviceTier !== null && acc?.serviceTier !== undefined
      ? (modelsCatalog?.serviceTierNames.get(acc.serviceTier) ?? acc.serviceTier)
      : null;

  const titles = needs('sessionIndex') ? readCodexSessionIndexTitles(ctx) : null;
  const threadTitle = (threadId !== null ? titles?.get(threadId) : undefined) ?? selected?.title ?? null;

  const hookState = threadId !== null && needs('hooks') ? readHookStateForSession(threadId, ctx) : null;

  const tools: RawToolEvent[] = [...(rollout?.tools ?? [])];
  if (hookState?.activeTool !== null && hookState?.activeTool !== undefined) {
    const alreadyRunning = tools.some((t) => t.status === 'running' && t.name === hookState.activeTool?.name);
    if (!alreadyRunning) {
      tools.unshift({
        id: `hook-${hookState.activeTool.sinceMs}`,
        name: hookState.activeTool.name,
        target: null,
        status: 'running',
        startedAtMs: hookState.activeTool.sinceMs,
        completedAtMs: null,
        durationMs: null,
      });
    }
  }

  const agents: RawAgentEvent[] = [...(rollout?.agents ?? [])];
  if (hookState !== null) {
    for (const [aid, info] of Object.entries(hookState.activeSubagents)) {
      if (!agents.some((a) => a.threadId === aid && a.status === 'running')) {
        agents.unshift({
          threadId: aid,
          name: aid.slice(0, 12),
          role: info.role,
          model: null,
          reasoningEffort: null,
          status: 'running',
          updatedAtMs: info.sinceMs,
        });
      }
    }
  }

  // Runs are filtered only against a complete set of threads: a guessed session, or subagents past the retained
  // limit, would hide the user's own runs.
  const { namedThreadId } = resolution;
  const ownThreadIds =
    namedThreadId === null || agents.length >= MAX_RETAINED_AGENTS
      ? []
      : [namedThreadId, ...agents.map((a) => a.threadId)];
  const runsCwd = options.targetCwd ?? (namedThreadId !== null ? cwd : ctx.cwd);

  const rateLimits = acc?.rateLimits ?? scanLatestCrossSessionRateLimits(rolloutOpts);
  const anchorCwd = options.targetCwd ?? ctx.cwd;
  const canQueryGit = needs('git') && isTrustedGitCwd(cwd, anchorCwd, ctx.platform);
  const git = hasGitOverride ? (gitOverride ?? null) : canQueryGit ? collectGitState(cwd, ctx) : null;

  const runState =
    hookState !== null &&
    (acc?.updatedAtMs === null || acc?.updatedAtMs === undefined || hookState.updatedAtMs >= acc.updatedAtMs)
      ? hookState.runState
      : (acc?.runState ?? (selected?.isLocked ? 'ready' : 'idle'));

  const mergedPolicies = mergePolicyPair(
    { approvalPolicy: acc?.approvalPolicy ?? null, sandboxPolicy: acc?.sandboxPolicy ?? null },
    selected !== null ? { approvalPolicy: selected.approvalPolicy, sandboxPolicy: selected.sandboxPolicy } : null,
  );

  return {
    gitCwd: canQueryGit ? cwd : null,
    needsGit: canQueryGit,
    state: {
      ...base,
      cliVersion: acc?.cliVersion ?? null,
      threadId,
      threadTitle,
      cwd,
      runState,
      model: model ?? hookState?.model ?? null,
      reasoningEffort,
      serviceTier,
      approvalPolicy: mergedPolicies.approvalPolicy,
      sandboxPolicy: mergedPolicies.sandboxPolicy,
      collaborationMode: acc?.collaborationMode ?? null,
      sameCwdSessionCount: resolution.sameCwdCount,
      context: {
        usedTokens: acc?.contextUsedTokens ?? null,
        effectiveWindow,
        usedPercentage: null,
        compactionCount: acc?.compactionCount ?? 0,
      },
      tokenTotals: acc?.tokenTotals ?? null,
      latestRequestUsage: acc?.latestRequestUsage ?? null,
      previousRequestUsage: acc?.previousRequestUsage ?? null,
      rateLimits,
      cost: null,
      performance: {
        lastTurnTtftMs: acc?.lastTurnTtftMs ?? null,
        decodeTokensPerSec: acc?.decodeTokensPerSec ?? null,
        decodeSampleTokens: acc?.decodeSampleTokens ?? null,
        decodeSampleMs: acc?.decodeSampleMs ?? null,
      },
      git,
      tools,
      skills: rollout?.skills ?? [],
      mcps: rollout?.mcps ?? [],
      agents,
      loadedMcpServers: acc?.loadedMcpServers ?? [],
      loadedSkills: acc?.loadedSkills ?? [],
      pendingApproval: hookState?.pendingApproval ?? null,
      agentRuns: collectAgentRuns(ctx, runsCwd, options.agentRunScope === 'project' ? 'project' : ownThreadIds),
      sessionStartedAtMs: acc?.sessionStartedAtMs ?? selected?.createdAtMs ?? null,
      updatedAtMs: Math.max(acc?.updatedAtMs ?? 0, hookState?.updatedAtMs ?? 0, selected?.updatedAtMs ?? 0) || null,
    },
  };
}

export function createPassiveRolloutAdapter(): TelemetrySource {
  return {
    id: 'passive-rollout',
    collect(ctx: RuntimeContext, options: CollectSessionOptions = {}): SessionState {
      return buildPassiveSessionState(ctx, options).state;
    },
    async collectAsync(ctx: RuntimeContext, options: CollectSessionOptions = {}): Promise<SessionState> {
      await yieldEventLoopTurn();
      if (options.signal?.aborted) return createEmptySessionState('passive');
      const built = buildPassiveSessionState(ctx, options, null, true);
      if (!built.needsGit || built.gitCwd === null || options.signal?.aborted) return built.state;
      await yieldEventLoopTurn();
      if (options.signal?.aborted) return built.state;
      const git = await collectGitStateAsync(built.gitCwd, ctx, options.signal);
      return { ...built.state, git };
    },
  };
}
