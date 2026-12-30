export interface NormalizedToolItem {
	readonly id: string;
	readonly name: string;
	readonly target: string | null;
	readonly status: ActivityItemStatus;
	readonly count: number;
	readonly durationMs: number | null;
	readonly lastAtMs: number;
}

export interface NormalizedSkillItem {
	readonly name: string;
	readonly source: "explicit" | "implicit" | "loaded";
	readonly invokedCount: number;
	readonly lastUsedAtMs: number;
}

export interface NormalizedMcpItem {
	readonly server: string;
	readonly tool: string | null;
	readonly status: ActivityItemStatus | "mounted";
	readonly callCount: number;
	readonly failCount: number;
	readonly durationMs: number | null;
	readonly lastAtMs: number;
}

export interface NormalizedAgentItem {
	readonly threadId: string;
	readonly name: string;
	readonly role: string | null;
	readonly model: string | null;
	readonly reasoningEffort: string | null;
	readonly status: ActivityItemStatus;
	readonly updatedAtMs: number;
}

export interface ToolFrequencySummary {
	readonly name: string;
	readonly totalCount: number;
	readonly runningCount: number;
	readonly failedCount: number;
	readonly lastAtMs: number;
}

export interface ActivitySummary {
	readonly toolsRunning: number;
	readonly toolsCompleted: number;
	readonly toolsFailed: number;
	readonly skillsInvoked: number;
	readonly skillsLoaded: number;
	readonly mcpsRunning: number;
	readonly mcpsInvoked: number;
	readonly mcpsMounted: number;
	readonly mcpsFailed: number;
	readonly agentsRunning: number;
	readonly agentsFailed: number;
	readonly agentsTotal: number;
}

export interface AggregatedActivity {
	readonly summary: ActivitySummary;
	readonly tools: readonly NormalizedToolItem[];
	readonly toolFrequencies: readonly ToolFrequencySummary[];
	readonly skills: readonly NormalizedSkillItem[];
	readonly mcps: readonly NormalizedMcpItem[];
	readonly agents: readonly NormalizedAgentItem[];
}

export type FinishedAgentJobState = "success" | "failed" | "timeout" | "timeout_partial" | "cancelled";

export type AgentJobPhase = "queued" | "running" | "quiet" | "stalled" | "interrupted" | FinishedAgentJobState;

export interface RawAgentJob {
	readonly name: string;
	readonly title: string;
	readonly state: "queued" | "running" | FinishedAgentJobState;
	readonly startedAtMs: number;
	readonly lastAtMs: number;
	readonly endedAtMs: number | null;
	readonly action: string;
	readonly steps: number;
	readonly reason: string;
}

export interface RawAgentRun {
	readonly closedAtMs: number | null;
	readonly jobs: readonly RawAgentJob[];
	readonly isDispatcherAlive: boolean;
	/** Client to name on the rows; empty when unknown, or when every row belongs to the displayed session. */
	readonly dispatcher?: string;
}

export interface ResolvedAgentJob extends Pick<RawAgentJob, "name" | "title" | "action" | "steps" | "reason"> {
	readonly phase: AgentJobPhase;
	readonly dispatcher: string;
	readonly elapsedSec: number;
	readonly silentSec: number;
}

export declare function createDefaultHudConfig(preset?: PresetId): HudConfig;

export interface ParseHudConfigOptions {
	readonly strict?: boolean;
	readonly defaultPreset?: PresetId;
}

export interface ParsedHudConfigResult {
	readonly config: HudConfig;
	readonly warnings: readonly string[];
}

export declare function parseHudConfig(raw: unknown, options?: ParseHudConfigOptions): ParsedHudConfigResult;

export interface ResolveEffectiveConfigOptions {
	readonly termWidth?: number;
	readonly detectedColorMode?: ResolvedColorMode;
	readonly presetOverride?: PresetId;
}

export declare function resolveEffectiveConfig(cfg: HudConfig, options?: ResolveEffectiveConfigOptions): EffectiveConfig;

export declare const NODE_RANGE_LABEL: string;

export declare function isSupportedNodeVersion(version: string): boolean;

export declare function nonEmptyStr(value: unknown): string | undefined;

export declare const CODEX_HOME_READ_ALLOWLIST: readonly string[];

export declare const CODEX_HOME_DENYLIST: readonly string[];

export declare const HUD_CONFIG_FILENAME: string;

export declare const HUD_HOOKS_BACKUP_FILENAME: string;

export type PermissionModeId = "yolo" | "full-access" | "auto-approve" | "read-only";

export interface PolicyPair {
	readonly approvalPolicy: string | null;
	readonly sandboxPolicy: string | null;
}

export interface ResolvedPermissionsInfo {
	readonly mode: PermissionModeId;
	readonly label: string;
	readonly severity: HudSeverity;
}

export declare function mergePolicyPair(primary: PolicyPair, fallback: PolicyPair | null | undefined): PolicyPair;

export declare function normalizeApprovalPolicy(raw: unknown): string | null;

export declare function normalizeSandboxPolicy(raw: unknown): string | null;

export declare function resolvePermissionsInfo(approvalPolicy: string | null, sandboxPolicy: string | null): ResolvedPermissionsInfo | null;

export declare const URGENT_QUOTA_ETA_SEC: number;

export type QuotaPaceStatus = "settling" | "on_track" | "depleting" | "depleted";

export interface QuotaPaceForecast {
	readonly status: QuotaPaceStatus;
	readonly windowSec: number;
	readonly elapsedSec: number;
	readonly remainingSec: number;
	readonly usedFraction: number;
	readonly projectedEndUsed: number;
	readonly projectedRemainingPct: number;
	readonly etaToZeroSec: number | null;
}

export interface ResolvedQuotaWindow {
	readonly key: "primary" | "secondary";
	readonly label: string;
	readonly usedPercent: number;
	readonly remainingPercent: number;
	readonly windowMinutes: number;
	readonly resetsAtSec: number | null;
	readonly remainingSeconds: number | null;
	readonly windowExpired: boolean;
	readonly pace: QuotaPaceForecast | null;
}

export interface ResolvedQuotaState {
	readonly windows: readonly ResolvedQuotaWindow[];
	readonly isStale: boolean;
	readonly isCrossSessionFallback: boolean;
	readonly observedAtMs: number | null;
}

export interface FormattedQuotaPct {
	readonly text: string;
	readonly isFull: boolean;
}

export declare function formatRemainingQuotaPct(pct: number): FormattedQuotaPct;

export type CollectorId = "rollout" | "git" | "hooks" | "sessionIndex" | "modelsCache";

export type HudSeverity = "info" | "warning" | "danger";

export interface LineModuleSpec {
	readonly id: LineModuleId;
	readonly label: string;
	readonly description: string;
	readonly requiredCollectors: readonly CollectorId[];
}

export declare const LINE_MODULE_IDS: readonly ["identity", "usage", "activity", "tools", "skills", "mcps", "agents"];

export type LineModuleId = (typeof LINE_MODULE_IDS)[number];

export declare const LINE_MODULES: readonly LineModuleSpec[];

export declare const INLINE_SEGMENT_IDS: readonly ["model", "git", "duration", "perf", "badges", "context", "quota", "cost"];

export type InlineSegmentId = (typeof INLINE_SEGMENT_IDS)[number];

export interface InlineSegmentSpec {
	readonly id: InlineSegmentId;
	readonly label: string;
	readonly lineId: "identity" | "usage";
	readonly description: string;
}

export declare const INLINE_SEGMENTS: readonly InlineSegmentSpec[];

export declare const PRESET_IDS: readonly ["full", "compact", "agents", "minimal", "zen", "supplement"];

export type PresetId = (typeof PRESET_IDS)[number];

export interface PresetSpec {
	readonly id: PresetId;
	readonly label: string;
	readonly description: string;
	readonly lines: readonly LineModuleId[];
	readonly segments: readonly InlineSegmentId[];
	readonly maxItemsPerLine: number;
}

export declare const PRESETS: readonly PresetSpec[];

export declare const COLOR_MODES: readonly ["auto", "truecolor", "ansi16", "none"];

export type ColorMode = (typeof COLOR_MODES)[number];

export type ResolvedColorMode = "truecolor" | "ansi16" | "none";

export declare const COST_CURRENCIES: readonly ["usd", "cny"];

export type CostCurrency = (typeof COST_CURRENCIES)[number];

export interface HudConfig {
	readonly v: 1;
	readonly preset: PresetId;
	readonly lines: readonly LineModuleId[];
	readonly segments: readonly InlineSegmentId[];
	readonly colorMode: ColorMode;
	readonly showTitle: boolean;
	readonly osc8Links: boolean;
	readonly costCurrency: CostCurrency;
	readonly usdToCnyRate: number;
	readonly maxItemsPerLine: number;
	readonly narrowBreakpoint: number;
	readonly refreshMs: number;
	readonly staleAfterSec: number;
}

export interface EffectiveConfig extends HudConfig {
	readonly isNarrow: boolean;
	readonly termWidth: number;
	readonly resolvedColorMode: ResolvedColorMode;
	readonly requiredCollectors: ReadonlySet<CollectorId>;
}

export type ConfigFieldKey = Exclude<keyof HudConfig, "v">;

export interface ConfigFieldSpec {
	readonly key: ConfigFieldKey;
	readonly kind: "enum" | "enum-list" | "boolean" | "number" | "integer";
	readonly label: string;
	readonly description: string;
	readonly options?: readonly string[];
	readonly min?: number;
	readonly max?: number;
}

export declare const CONFIG_FIELDS: readonly ConfigFieldSpec[];

export type SessionSource = "mcp" | "passive" | "fixture";

export type AgentRunState = "starting" | "ready" | "working" | "waiting" | "thinking" | "idle";

export type ActivityItemStatus = "running" | "completed" | "failed" | "interrupted";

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
	readonly source: "explicit" | "implicit" | "loaded";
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

export declare function createEmptySessionState(source?: SessionSource): SessionState;

export interface ResolvedContextTelemetry {
	readonly usedTokens: number | null;
	readonly effectiveWindow: number | null;
	readonly usedPercent: number | null;
	readonly compactionCount: number;
}

export interface ResolvedCacheTelemetry {
	readonly hitPercent: number | null;
	readonly isCumulativeFallback: boolean;
	readonly anomalyDropPp: number | null;
}

export interface ResolvedPerformanceTelemetry {
	readonly cache: ResolvedCacheTelemetry;
	readonly lastTurnTtftMs: number | null;
	readonly decodeTokensPerSec: number | null;
}

export interface ResolvedCostTelemetry {
	readonly formatted: string;
	readonly totalCostUsd: number | null;
	readonly totalCredits: number | null;
}

export declare function sanitizeTerminalText(text: string): string;

export declare function escapeTmuxText(text: string): string;

export type HudBadgeId = "approval" | "cache-anomaly" | "multi-session" | "stale-quota" | "compacted";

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

export declare function buildSnapshotViewModel(state: SessionState, config: EffectiveConfig, nowMs: number): SnapshotViewModel;

export declare const PREVIEW_FIXTURE_NOW_MS: number;

export declare function createPreviewSessionState(): SessionState;

export interface AnsiBarRenderOptions {
	readonly snapshotUri?: string | null;
	readonly singleLine?: boolean;
}

export declare function renderAnsiBar(vm: SnapshotViewModel, options?: AnsiBarRenderOptions): string;

export type UiTreeStatusColor = "status-model" | "status-path" | "status-branch" | "status-state" | "status-usage" | "status-limit" | "status-metadata" | "status-mode" | "status-thread" | "status-progress";

export type UiTreeColor = "primary" | "surface" | "accent" | "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white" | UiTreeStatusColor | `#${string}`;

export type UiTreeBadgeTone = "secondary" | "info" | "success" | "warning" | "danger";

export interface UiTextProps {
	readonly color?: UiTreeColor;
	readonly weight?: "normal" | "bold";
	readonly italic?: boolean;
	readonly underline?: boolean;
}

export interface UiTextNode {
	readonly type: "text";
	readonly props?: UiTextProps;
	readonly children: readonly (UiTreeNode | null)[];
}

export interface UiLinkProps {
	readonly href: string;
	readonly title?: string;
}

export interface UiLinkNode {
	readonly type: "link";
	readonly props: UiLinkProps;
	readonly children: readonly (UiTreeNode | null)[];
}

export interface UiBadgeProps {
	readonly color?: UiTreeBadgeTone;
}

export interface UiBadgeNode {
	readonly type: "badge";
	readonly props?: UiBadgeProps;
	readonly children: readonly [string];
}

export interface UiRowProps {
	readonly gap: number;
	readonly background?: UiTreeColor;
	readonly wrap?: "nowrap" | "wrap";
}

export interface UiRowNode {
	readonly type: "row";
	readonly props: UiRowProps;
	readonly children: readonly (UiTreeNode | null)[];
}

export interface UiColProps {
	readonly gap: number;
}

export interface UiColNode {
	readonly type: "col";
	readonly props: UiColProps;
	readonly children: readonly (UiTreeNode | null)[];
}

export type UiTreeNode = UiTextNode | UiLinkNode | UiBadgeNode | UiRowNode | UiColNode | string;

export declare function renderMcpUiTree(vm: SnapshotViewModel): UiTreeNode | null;

export declare function renderTmuxBar(vm: SnapshotViewModel): string;

export interface CodexHudMetadata {
	readonly name: string;
	readonly nodeRange: string;
}

















export declare const CODEX_HUD_METADATA: CodexHudMetadata;
