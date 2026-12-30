import { aggregateSessionActivity, type AggregatedActivity } from './activity.ts';
import { resolveAgentJobs, type ResolvedAgentJob } from './agent-progress.ts';
import { isFiniteNum } from './guards.ts';
import { MAX_POLICY_LABEL_CHARS, resolvePermissionsInfo, type ResolvedPermissionsInfo } from './permissions.ts';
import { resolveQuotaState, type ResolvedQuotaState } from './quota.ts';
import type { EffectiveConfig, HudSeverity, InlineSegmentId, LineModuleId } from './schema.ts';
import type { AgentRunState, SessionSource, SessionState } from './session-state.ts';
import {
  resolveContextTelemetry,
  resolveCostTelemetry,
  resolvePerformanceTelemetry,
  type ResolvedContextTelemetry,
  type ResolvedCostTelemetry,
  type ResolvedPerformanceTelemetry,
} from './telemetry.ts';
import { sanitizeTerminalLabel, truncatePlainChars } from './text.ts';

export type HudBadgeId = 'approval' | 'cache-anomaly' | 'multi-session' | 'stale-quota' | 'compacted';
export type HudBadgeSeverity = HudSeverity;

export interface HudBadge {
  readonly id: HudBadgeId;
  readonly label: string;
  readonly severity: HudBadgeSeverity;
}

export interface ResolvedModelInfo {
  readonly name: string | null;
  readonly effort: string | null;
  readonly serviceTier: string | null;
  readonly mode: string | null;
  readonly approvalPolicy: string | null;
  readonly sandboxPolicy: string | null;
}

export interface ResolvedGitInfo {
  readonly branch: string;
  readonly detached: boolean;
  readonly dirty: boolean;
  readonly changedFiles: number;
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
  readonly flags: string;
  readonly aheadBehind: string;
  readonly summary: string;
}

export interface SnapshotViewModel {
  readonly generatedAtMs: number;
  readonly sessionStartedAtMs: number | null;
  readonly elapsedSeconds: number | null;
  readonly source: SessionSource;
  readonly cliVersion: string | null;
  readonly threadId: string | null;
  readonly title: string | null;
  readonly cwd: string | null;
  readonly cwdBasename: string | null;
  readonly runState: AgentRunState;
  readonly model: ResolvedModelInfo;
  readonly permissions: ResolvedPermissionsInfo | null;
  readonly git: ResolvedGitInfo | null;
  readonly context: ResolvedContextTelemetry;
  readonly quota: ResolvedQuotaState | null;
  readonly performance: ResolvedPerformanceTelemetry;
  readonly cost: ResolvedCostTelemetry | null;
  readonly activity: AggregatedActivity;
  readonly agentJobs: readonly ResolvedAgentJob[];
  readonly badges: readonly HudBadge[];
  readonly enabledLines: readonly LineModuleId[];
  readonly enabledSegments: ReadonlySet<InlineSegmentId>;
  readonly config: EffectiveConfig;
}

function extractCwdBasename(cwd: string | null): string | null {
  if (cwd === null || cwd.length === 0) return null;
  const normalized = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (normalized.length === 0) return '/';
  const idx = normalized.lastIndexOf('/');
  const base = idx >= 0 ? normalized.slice(idx + 1) : normalized;
  const clean = truncatePlainChars(base, 40);
  return clean.length > 0 ? clean : null;
}

function normalizeServiceTier(raw: string | null): string | null {
  if (raw === null) return null;
  const clean = sanitizeTerminalLabel(raw);
  const low = clean.toLowerCase();
  if (clean.length === 0 || low === 'default' || low === 'standard' || low === 'normal') {
    return null;
  }
  if (low === 'priority' || low === 'fast') return 'Fast';
  return truncatePlainChars(clean, 20);
}

function resolveGitInfo(raw: SessionState['git']): ResolvedGitInfo | null {
  if (raw === null || raw.branch === null) return null;
  const branch = truncatePlainChars(raw.branch, 48);
  if (branch.length === 0) return null;
  const staged = Math.max(0, Math.floor(raw.staged));
  const unstaged = Math.max(0, Math.floor(raw.unstaged));
  const untracked = Math.max(0, Math.floor(raw.untracked));
  const deleted = Math.max(0, Math.floor(raw.deleted));
  const renamed = Math.max(0, Math.floor(raw.renamed));
  const conflicted = Math.max(0, Math.floor(raw.conflicted));
  const stash = Math.max(0, Math.floor(raw.stash));
  const ahead = Math.max(0, Math.floor(raw.ahead));
  const behind = Math.max(0, Math.floor(raw.behind));
  const diffAdded = Number.isSafeInteger(raw.diffAdded) ? Math.max(0, raw.diffAdded ?? 0) : 0;
  const diffDeleted = Number.isSafeInteger(raw.diffDeleted) ? Math.max(0, raw.diffDeleted ?? 0) : 0;
  const changedFiles = Number.isSafeInteger(raw.changedFiles)
    ? Math.max(0, raw.changedFiles ?? 0)
    : Math.max(staged, unstaged, deleted, renamed) + untracked + conflicted;
  const dirty = raw.dirty || changedFiles > 0;

  const flags = conflicted > 0 ? `=${conflicted}` : '';

  let aheadBehind = '';
  if (ahead > 0) aheadBehind += `↑${ahead}`;
  if (behind > 0) aheadBehind += `↓${behind}`;

  const suffixParts: string[] = [];
  if (flags.length > 0) suffixParts.push(flags);
  if (aheadBehind.length > 0) suffixParts.push(aheadBehind);

  const prefix = raw.detached ? `@${branch}` : branch;
  const innerSuffix = suffixParts.length > 0 ? ` ${suffixParts.join(' ')}` : changedFiles === 0 && dirty ? '*' : '';
  const summary = `${prefix}${innerSuffix}`;
  return {
    branch,
    detached: raw.detached,
    dirty,
    changedFiles,
    staged,
    unstaged,
    untracked,
    deleted,
    renamed,
    conflicted,
    stash,
    ahead,
    behind,
    diffAdded,
    diffDeleted,
    flags,
    aheadBehind,
    summary,
  };
}

function buildBadges(
  state: SessionState,
  context: ResolvedContextTelemetry,
  quota: ResolvedQuotaState | null,
  performance: ResolvedPerformanceTelemetry,
): HudBadge[] {
  const badges: HudBadge[] = [];
  if (state.pendingApproval !== null) {
    const tool = state.pendingApproval.toolName !== null ? truncatePlainChars(state.pendingApproval.toolName, 24) : '';
    badges.push({
      id: 'approval',
      label: tool.length > 0 ? `! Approval (${tool})` : '! Approval',
      severity: 'danger',
    });
  }
  if (performance.cache.anomalyDropPp !== null) {
    badges.push({
      id: 'cache-anomaly',
      label: `! Cache -${performance.cache.anomalyDropPp}pp`,
      severity: 'warning',
    });
  }
  if (state.sameCwdSessionCount > 1) {
    badges.push({
      id: 'multi-session',
      label: `1/${state.sameCwdSessionCount} in cwd`,
      severity: 'info',
    });
  }
  if (quota !== null && quota.isStale) {
    badges.push({
      id: 'stale-quota',
      label: quota.isCrossSessionFallback ? 'quota:cached' : 'quota:stale',
      severity: 'info',
    });
  }
  if (context.compactionCount > 0) {
    badges.push({
      id: 'compacted',
      label: `cmp:${context.compactionCount}`,
      severity: 'info',
    });
  }
  return badges;
}

export function buildSnapshotViewModel(state: SessionState, config: EffectiveConfig, nowMs: number): SnapshotViewModel {
  const context = resolveContextTelemetry(state.context);
  const quota = resolveQuotaState(state.rateLimits, nowMs, config.staleAfterSec);
  const performance = resolvePerformanceTelemetry(
    state.performance,
    state.latestRequestUsage,
    state.previousRequestUsage,
    state.tokenTotals,
  );
  const cost = resolveCostTelemetry(state.cost, config.costCurrency, config.usdToCnyRate);
  const activity = aggregateSessionActivity({
    tools: state.tools,
    skills: state.skills,
    mcps: state.mcps,
    agents: state.agents,
    loadedMcpServers: state.loadedMcpServers,
    loadedSkills: state.loadedSkills,
  });
  const git = resolveGitInfo(state.git);
  const badges = buildBadges(state, context, quota, performance);

  const rawTitle = config.showTitle && state.threadTitle !== null ? truncatePlainChars(state.threadTitle, 80) : null;
  const title = rawTitle !== null && rawTitle.length > 0 ? rawTitle : null;
  const rawCwd = state.cwd !== null ? sanitizeTerminalLabel(state.cwd) : null;
  const cwd = rawCwd !== null && rawCwd.length > 0 ? rawCwd : null;

  const modelName = state.model !== null ? truncatePlainChars(state.model, 48) : null;
  const effort = state.reasoningEffort !== null ? truncatePlainChars(state.reasoningEffort, 16) : null;
  const collabMode =
    state.collaborationMode !== null && state.collaborationMode.toLowerCase() !== 'default'
      ? truncatePlainChars(state.collaborationMode, 20)
      : null;

  const sessionStartedAtMs =
    isFiniteNum(state.sessionStartedAtMs) && state.sessionStartedAtMs > 0 ? Math.floor(state.sessionStartedAtMs) : null;
  const elapsedSeconds =
    sessionStartedAtMs !== null ? Math.max(0, Math.floor((nowMs - sessionStartedAtMs) / 1000)) : null;

  const rawApprovalPolicy =
    state.approvalPolicy !== null ? truncatePlainChars(state.approvalPolicy, MAX_POLICY_LABEL_CHARS) : null;
  const rawSandboxPolicy =
    state.sandboxPolicy !== null ? truncatePlainChars(state.sandboxPolicy, MAX_POLICY_LABEL_CHARS) : null;
  const approvalPolicy = rawApprovalPolicy !== null && rawApprovalPolicy.length > 0 ? rawApprovalPolicy : null;
  const sandboxPolicy = rawSandboxPolicy !== null && rawSandboxPolicy.length > 0 ? rawSandboxPolicy : null;
  const permissions = resolvePermissionsInfo(approvalPolicy, sandboxPolicy);

  return {
    generatedAtMs: Math.floor(nowMs),
    sessionStartedAtMs,
    elapsedSeconds,
    source: state.source,
    cliVersion: state.cliVersion !== null ? truncatePlainChars(state.cliVersion, 32) : null,
    threadId: state.threadId !== null ? truncatePlainChars(state.threadId, 64) : null,
    title,
    cwd,
    cwdBasename: extractCwdBasename(cwd),
    runState: state.runState,
    model: {
      name: modelName !== null && modelName.length > 0 ? modelName : null,
      effort: effort !== null && effort.length > 0 ? effort : null,
      serviceTier: normalizeServiceTier(state.serviceTier),
      mode: collabMode !== null && collabMode.length > 0 ? collabMode : null,
      approvalPolicy,
      sandboxPolicy,
    },
    permissions,
    git,
    context,
    quota,
    performance,
    cost,
    activity,
    agentJobs: resolveAgentJobs(state.agentRuns ?? [], nowMs),
    badges,
    enabledLines: [...config.lines],
    enabledSegments: new Set(config.segments),
    config,
  };
}
