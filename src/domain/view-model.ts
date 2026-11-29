import { aggregateSessionActivity, type AggregatedActivity } from './activity.ts';
import { resolveQuotaState, type ResolvedQuotaState, type TimezoneOffsetResolver } from './quota.ts';
import type { EffectiveConfig, InlineSegmentId, LineModuleId } from './schema.ts';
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
export type HudBadgeSeverity = 'info' | 'warning' | 'danger';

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
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly ahead: number;
  readonly behind: number;
  readonly summary: string;
}

export interface SnapshotViewModel {
  readonly generatedAtMs: number;
  readonly source: SessionSource;
  readonly cliVersion: string | null;
  readonly threadId: string | null;
  readonly title: string | null;
  readonly cwd: string | null;
  readonly cwdBasename: string | null;
  readonly runState: AgentRunState;
  readonly model: ResolvedModelInfo;
  readonly git: ResolvedGitInfo | null;
  readonly context: ResolvedContextTelemetry;
  readonly quota: ResolvedQuotaState | null;
  readonly performance: ResolvedPerformanceTelemetry;
  readonly cost: ResolvedCostTelemetry | null;
  readonly activity: AggregatedActivity;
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
  const ahead = Math.max(0, Math.floor(raw.ahead));
  const behind = Math.max(0, Math.floor(raw.behind));
  const dirty = raw.dirty || staged > 0 || unstaged > 0 || untracked > 0;

  const flags: string[] = [];
  if (staged > 0) flags.push(`+${staged}`);
  if (unstaged > 0) flags.push(`~${unstaged}`);
  if (untracked > 0) flags.push(`?${untracked}`);
  if (dirty && flags.length === 0) flags.push('*');
  if (ahead > 0) flags.push(`^${ahead}`);
  if (behind > 0) flags.push(`v${behind}`);

  const prefix = raw.detached ? `@${branch}` : branch;
  const summary = flags.length > 0 ? `${prefix} ${flags.join(' ')}` : prefix;
  return { branch, detached: raw.detached, dirty, staged, unstaged, untracked, ahead, behind, summary };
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

export interface SnapshotViewModelOptions {
  readonly utcOffsetMinutes?: TimezoneOffsetResolver;
}

export function buildSnapshotViewModel(
  state: SessionState,
  config: EffectiveConfig,
  nowMs: number,
  options: SnapshotViewModelOptions = {},
): SnapshotViewModel {
  const context = resolveContextTelemetry(state.context);
  const quota = resolveQuotaState(state.rateLimits, nowMs, config.staleAfterSec, options.utcOffsetMinutes);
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

  return {
    generatedAtMs: Math.floor(nowMs),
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
      approvalPolicy: state.approvalPolicy !== null ? truncatePlainChars(state.approvalPolicy, 24) : null,
      sandboxPolicy: state.sandboxPolicy !== null ? truncatePlainChars(state.sandboxPolicy, 24) : null,
    },
    git,
    context,
    quota,
    performance,
    cost,
    activity,
    badges,
    enabledLines: [...config.lines],
    enabledSegments: new Set(config.segments),
    config,
  };
}
