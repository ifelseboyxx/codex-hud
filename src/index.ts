export interface CodexHudMetadata {
  readonly name: string;
  readonly nodeRange: string;
}

export {
  CODEX_HOME_DENYLIST,
  CODEX_HOME_READ_ALLOWLIST,
  HUD_CONFIG_FILENAME,
  HUD_HOOKS_BACKUP_FILENAME,
} from './domain/path-policy.ts';
export { isSupportedNodeVersion, NODE_RANGE_LABEL, nonEmptyStr } from './domain/guards.ts';
export { escapeTmuxText, sanitizeTerminalText } from './domain/text.ts';
export {
  COLOR_MODES,
  CONFIG_FIELDS,
  COST_CURRENCIES,
  INLINE_SEGMENT_IDS,
  INLINE_SEGMENTS,
  LINE_MODULE_IDS,
  LINE_MODULES,
  PRESET_IDS,
  PRESETS,
  type CollectorId,
  type ColorMode,
  type ConfigFieldKey,
  type ConfigFieldSpec,
  type CostCurrency,
  type EffectiveConfig,
  type HudConfig,
  type HudSeverity,
  type InlineSegmentId,
  type InlineSegmentSpec,
  type LineModuleId,
  type LineModuleSpec,
  type PresetId,
  type PresetSpec,
  type ResolvedColorMode,
} from './domain/schema.ts';
export {
  createDefaultHudConfig,
  parseHudConfig,
  resolveEffectiveConfig,
  type ParsedHudConfigResult,
  type ParseHudConfigOptions,
  type ResolveEffectiveConfigOptions,
} from './domain/config.ts';
export {
  createEmptySessionState,
  type ActivityItemStatus,
  type AgentRunState,
  type RawAgentEvent,
  type RawContextUsage,
  type RawCostMetrics,
  type RawGitState,
  type RawMcpEvent,
  type RawPendingApproval,
  type RawPerformanceMetrics,
  type RawQuotaWindow,
  type RawRateLimits,
  type RawRequestUsageSample,
  type RawSkillEvent,
  type RawTokenTotals,
  type RawToolEvent,
  type SessionSource,
  type SessionState,
} from './domain/session-state.ts';
export {
  type ActivitySummary,
  type AggregatedActivity,
  type NormalizedAgentItem,
  type NormalizedMcpItem,
  type NormalizedSkillItem,
  type NormalizedToolItem,
  type ToolFrequencySummary,
} from './domain/activity.ts';
export {
  formatRemainingQuotaPct,
  URGENT_QUOTA_ETA_SEC,
  type FormattedQuotaPct,
  type QuotaPaceForecast,
  type QuotaPaceStatus,
  type ResolvedQuotaState,
  type ResolvedQuotaWindow,
} from './domain/quota.ts';
export {
  type AgentJobPhase,
  type FinishedAgentJobState,
  type RawAgentJob,
  type RawAgentRun,
  type ResolvedAgentJob,
} from './domain/agent-progress.ts';
export {
  type ResolvedCacheTelemetry,
  type ResolvedContextTelemetry,
  type ResolvedCostTelemetry,
  type ResolvedPerformanceTelemetry,
} from './domain/telemetry.ts';
export {
  mergePolicyPair,
  normalizeApprovalPolicy,
  normalizeSandboxPolicy,
  resolvePermissionsInfo,
  type PermissionModeId,
  type PolicyPair,
  type ResolvedPermissionsInfo,
} from './domain/permissions.ts';
export {
  buildSnapshotViewModel,
  type HudBadge,
  type HudBadgeId,
  type HudBadgeSeverity,
  type ResolvedGitInfo,
  type ResolvedModelInfo,
  type SnapshotViewModel,
} from './domain/view-model.ts';
export { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from './render/preview-fixture.ts';
export { renderAnsiBar, type AnsiBarRenderOptions } from './render/surfaces/ansi-bar.ts';
export {
  type UiBadgeNode,
  type UiBadgeProps,
  type UiColNode,
  type UiColProps,
  type UiLinkNode,
  type UiLinkProps,
  type UiRowNode,
  type UiRowProps,
  type UiTextNode,
  type UiTextProps,
  type UiTreeBadgeTone,
  type UiTreeColor,
  type UiTreeNode,
  type UiTreeStatusColor,
} from './render/surfaces/mcp-uitree-caps.ts';
export { renderMcpUiTree } from './render/surfaces/mcp-uitree.ts';
export { renderTmuxBar } from './render/surfaces/tmux-bar.ts';

export const CODEX_HUD_METADATA: CodexHudMetadata = {
  name: 'codex-hud',
  nodeRange: '^22.20.0 || >=24.0.0',
};
