export type CollectorId = 'rollout' | 'git' | 'hooks' | 'sessionIndex' | 'modelsCache';
export type HudSeverity = 'info' | 'warning' | 'danger';

export interface LineModuleSpec {
  readonly id: LineModuleId;
  readonly label: string;
  readonly description: string;
  readonly requiredCollectors: readonly CollectorId[];
}

export const LINE_MODULE_IDS = ['identity', 'usage', 'activity', 'tools', 'skills', 'mcps', 'agents'] as const;
export type LineModuleId = (typeof LINE_MODULE_IDS)[number];

export const LINE_MODULES: readonly LineModuleSpec[] = [
  {
    id: 'identity',
    label: 'Identity',
    description: 'Model capsule, folder and git status, session duration, performance telemetry, and badges',
    requiredCollectors: ['rollout', 'git', 'hooks', 'modelsCache'],
  },
  {
    id: 'usage',
    label: 'Usage',
    description: 'Context progress bar, 5h/7d quota countdown with depletion pace, and host cost',
    requiredCollectors: ['rollout', 'modelsCache'],
  },
  {
    id: 'activity',
    label: 'Activity',
    description: 'Compact summary of invoked skills, external MCP servers, and subagents',
    requiredCollectors: ['rollout', 'hooks'],
  },
  {
    id: 'tools',
    label: 'Tools',
    description: 'Running and recently completed built-in tools',
    requiredCollectors: ['rollout', 'hooks'],
  },
  {
    id: 'skills',
    label: 'Skills',
    description: 'Loaded and invoked skills',
    requiredCollectors: ['rollout'],
  },
  {
    id: 'mcps',
    label: 'MCPs',
    description: 'Mounted MCP servers and active or completed MCP tool calls',
    requiredCollectors: ['rollout', 'hooks'],
  },
  {
    id: 'agents',
    label: 'Agents',
    description: 'Multi-agent and subagent activity states',
    requiredCollectors: ['rollout', 'hooks'],
  },
];

export const INLINE_SEGMENT_IDS = ['model', 'git', 'duration', 'perf', 'badges', 'context', 'quota', 'cost'] as const;
export type InlineSegmentId = (typeof INLINE_SEGMENT_IDS)[number];

export interface InlineSegmentSpec {
  readonly id: InlineSegmentId;
  readonly label: string;
  readonly lineId: 'identity' | 'usage';
  readonly description: string;
}

export const INLINE_SEGMENTS: readonly InlineSegmentSpec[] = [
  { id: 'model', label: 'Model', lineId: 'identity', description: 'Model name, effort tier glyph, and service tier' },
  {
    id: 'git',
    label: 'Git',
    lineId: 'identity',
    description: 'Workspace folder, branch, dirty flags, ahead/behind status, and added/deleted lines',
  },
  { id: 'duration', label: 'Duration', lineId: 'identity', description: 'Elapsed session duration' },
  { id: 'perf', label: 'Perf', lineId: 'identity', description: 'Decode token/s, last-turn TTFT, and Cache%' },
  {
    id: 'badges',
    label: 'Badges',
    lineId: 'identity',
    description: 'Permissions mode (YOLO), approval, cache anomaly, compaction, and multi-session badges',
  },
  { id: 'context', label: 'Context', lineId: 'usage', description: 'Context progress bar and effective token budget' },
  {
    id: 'quota',
    label: 'Quota',
    lineId: 'usage',
    description: '5h and 7d remaining quota, reset countdown, and depletion pace ETA',
  },
  { id: 'cost', label: 'Cost', lineId: 'usage', description: 'Host-reported session cost or credits' },
];

export const PRESET_IDS = ['full', 'compact', 'agents', 'minimal', 'zen', 'supplement'] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export interface PresetSpec {
  readonly id: PresetId;
  readonly label: string;
  readonly description: string;
  readonly lines: readonly LineModuleId[];
  readonly segments: readonly InlineSegmentId[];
  readonly maxItemsPerLine: number;
}

export const PRESETS: readonly PresetSpec[] = [
  {
    id: 'full',
    label: 'Full',
    description: 'Complete multi-line HUD for native MCP or wide companion views',
    lines: ['identity', 'usage', 'activity', 'tools', 'skills', 'mcps', 'agents'],
    segments: ['model', 'git', 'duration', 'perf', 'badges', 'context', 'quota', 'cost'],
    maxItemsPerLine: 4,
  },
  {
    id: 'compact',
    label: 'Compact',
    description: 'Compact 3-row HUD with identity, usage, and invoked skills, external MCPs, and subagents',
    lines: ['identity', 'usage', 'activity'],
    segments: ['model', 'git', 'duration', 'perf', 'badges', 'context', 'quota', 'cost'],
    maxItemsPerLine: 3,
  },
  {
    id: 'agents',
    label: 'Agents',
    description: 'Multi-agent focused layout highlighting subagents, tools, and MCP calls',
    lines: ['identity', 'usage', 'agents', 'tools', 'mcps'],
    segments: ['model', 'git', 'duration', 'perf', 'badges', 'context', 'quota'],
    maxItemsPerLine: 4,
  },
  {
    id: 'minimal',
    label: 'Minimal',
    description: 'Two rows with core model, duration, context, quota, and alert indicators',
    lines: ['identity', 'usage'],
    segments: ['model', 'duration', 'badges', 'context', 'quota'],
    maxItemsPerLine: 2,
  },
  {
    id: 'zen',
    label: 'Zen',
    description: 'Single usage row with context and quota only',
    lines: ['usage'],
    segments: ['context', 'quota'],
    maxItemsPerLine: 2,
  },
  {
    id: 'supplement',
    label: 'Supplement',
    description: 'External companion default showing only metrics absent from built-in Codex footer',
    lines: ['identity', 'usage', 'activity', 'tools', 'skills', 'mcps', 'agents'],
    segments: ['git', 'duration', 'perf', 'badges', 'quota'],
    maxItemsPerLine: 4,
  },
];

export const COLOR_MODES = ['auto', 'truecolor', 'ansi16', 'none'] as const;
export type ColorMode = (typeof COLOR_MODES)[number];
export type ResolvedColorMode = 'truecolor' | 'ansi16' | 'none';

export const COST_CURRENCIES = ['usd', 'cny'] as const;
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

export type ConfigFieldKey = Exclude<keyof HudConfig, 'v'>;

export interface ConfigFieldSpec {
  readonly key: ConfigFieldKey;
  readonly kind: 'enum' | 'enum-list' | 'boolean' | 'number' | 'integer';
  readonly label: string;
  readonly description: string;
  readonly options?: readonly string[];
  readonly min?: number;
  readonly max?: number;
}

export const CONFIG_FIELDS: readonly ConfigFieldSpec[] = [
  { key: 'preset', kind: 'enum', label: 'Preset', description: 'Base HUD layout preset', options: PRESET_IDS },
  {
    key: 'lines',
    kind: 'enum-list',
    label: 'Line Modules',
    description: 'Ordered HUD rows to render',
    options: LINE_MODULE_IDS,
  },
  {
    key: 'segments',
    kind: 'enum-list',
    label: 'Inline Segments',
    description: 'Toggleable fields inside identity and usage rows',
    options: INLINE_SEGMENT_IDS,
  },
  {
    key: 'colorMode',
    kind: 'enum',
    label: 'Color Mode',
    description: 'Terminal color output mode',
    options: COLOR_MODES,
  },
  {
    key: 'showTitle',
    kind: 'boolean',
    label: 'Show Title',
    description: 'Show sanitized session title in inspector and snapshots',
  },
  {
    key: 'osc8Links',
    kind: 'boolean',
    label: 'OSC 8 Links',
    description: 'Emit clickable OSC 8 file links on supported external ANSI terminals',
  },
  {
    key: 'costCurrency',
    kind: 'enum',
    label: 'Cost Currency',
    description: 'Display currency for host-reported USD cost',
    options: COST_CURRENCIES,
  },
  {
    key: 'usdToCnyRate',
    kind: 'number',
    label: 'USD/CNY Rate',
    description: 'Offline exchange rate used when costCurrency is cny',
    min: 0.01,
    max: 1000,
  },
  {
    key: 'maxItemsPerLine',
    kind: 'integer',
    label: 'Max Items/Line',
    description: 'Maximum items shown before +N more overflow per activity row',
    min: 1,
    max: 12,
  },
  {
    key: 'narrowBreakpoint',
    kind: 'integer',
    label: 'Narrow Width',
    description: 'Terminal width threshold below which compact layout applies',
    min: 40,
    max: 160,
  },
  {
    key: 'refreshMs',
    kind: 'integer',
    label: 'Refresh (ms)',
    description: 'Watch mode refresh interval in milliseconds',
    min: 250,
    max: 10_000,
  },
  {
    key: 'staleAfterSec',
    kind: 'integer',
    label: 'Stale After (s)',
    description: 'Seconds after which an unrefreshed quota snapshot is flagged stale',
    min: 60,
    max: 86_400,
  },
];

export const LINE_MODULE_MAP: ReadonlyMap<LineModuleId, LineModuleSpec> = new Map(
  LINE_MODULES.map((spec) => [spec.id, spec]),
);

export const PRESET_MAP: ReadonlyMap<PresetId, PresetSpec> = new Map(PRESETS.map((spec) => [spec.id, spec]));

export const CONFIG_FIELD_MAP: ReadonlyMap<ConfigFieldKey, ConfigFieldSpec> = new Map(
  CONFIG_FIELDS.map((spec) => [spec.key, spec]),
);
