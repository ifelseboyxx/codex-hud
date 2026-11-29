import { clampNum, isFiniteNum, isPlainObject, stripUnsafeKeys } from './guards.ts';
import {
  COLOR_MODES,
  CONFIG_FIELD_MAP,
  COST_CURRENCIES,
  INLINE_SEGMENT_IDS,
  LINE_MODULE_IDS,
  LINE_MODULE_MAP,
  PRESET_IDS,
  PRESET_MAP,
  type CollectorId,
  type ColorMode,
  type ConfigFieldKey,
  type CostCurrency,
  type EffectiveConfig,
  type HudConfig,
  type InlineSegmentId,
  type LineModuleId,
  type PresetId,
  type ResolvedColorMode,
} from './schema.ts';

const LINE_ID_SET: ReadonlySet<string> = new Set(LINE_MODULE_IDS);
const SEGMENT_ID_SET: ReadonlySet<string> = new Set(INLINE_SEGMENT_IDS);
const PRESET_ID_SET: ReadonlySet<string> = new Set(PRESET_IDS);
const COLOR_MODE_SET: ReadonlySet<string> = new Set(COLOR_MODES);
const CURRENCY_SET: ReadonlySet<string> = new Set(COST_CURRENCIES);

const DEFAULT_USD_TO_CNY_RATE = 7.2;
const DEFAULT_NARROW_BREAKPOINT = 80;
const DEFAULT_REFRESH_MS = 1000;
const DEFAULT_STALE_AFTER_SEC = 1800;
const DEFAULT_TERM_WIDTH = 120;
const NARROW_LINE_PRIORITY: readonly LineModuleId[] = [
  'identity',
  'usage',
  'activity',
  'agents',
  'tools',
  'mcps',
  'skills',
];

function selectNarrowLines(lines: readonly LineModuleId[]): LineModuleId[] {
  if (lines.length <= 3) return [...lines];
  const enabled = new Set(lines);
  const picked = new Set(NARROW_LINE_PRIORITY.filter((id) => enabled.has(id)).slice(0, 3));
  return lines.filter((id) => picked.has(id));
}

export function createDefaultHudConfig(preset: PresetId = 'full'): HudConfig {
  const spec = PRESET_MAP.get(preset) ?? PRESET_MAP.get('full')!;
  return {
    v: 1,
    preset: spec.id,
    lines: [...spec.lines],
    segments: [...spec.segments],
    colorMode: 'auto',
    showTitle: true,
    osc8Links: true,
    costCurrency: 'usd',
    usdToCnyRate: DEFAULT_USD_TO_CNY_RATE,
    maxItemsPerLine: spec.maxItemsPerLine,
    narrowBreakpoint: DEFAULT_NARROW_BREAKPOINT,
    refreshMs: DEFAULT_REFRESH_MS,
    staleAfterSec: DEFAULT_STALE_AFTER_SEC,
  };
}

export function cloneHudConfig(cfg: HudConfig): HudConfig {
  return {
    ...cfg,
    lines: [...cfg.lines],
    segments: [...cfg.segments],
  };
}

function formatUnknownValue(val: unknown): string {
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val) ?? 'undefined';
  } catch {
    return '[unserializable]';
  }
}

function parseEnumList<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
  fieldName: string,
  strict: boolean,
  warnings: string[],
): T[] | null {
  if (!Array.isArray(raw)) {
    warnings.push(`${fieldName}: expected array`);
    if (strict) throw new Error(`Invalid config field '${fieldName}': expected array`);
    return null;
  }
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      const desc = formatUnknownValue(item);
      warnings.push(`${fieldName}: invalid item '${desc}'`);
      if (strict) throw new Error(`Invalid config item in '${fieldName}': '${desc}'`);
      continue;
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item as T);
    }
  }
  return out;
}

function parseBoundedNumber(raw: unknown, key: ConfigFieldKey, strict: boolean, warnings: string[]): number | null {
  const spec = CONFIG_FIELD_MAP.get(key);
  const min = spec?.min ?? Number.NEGATIVE_INFINITY;
  const max = spec?.max ?? Number.POSITIVE_INFINITY;
  if (!isFiniteNum(raw)) {
    warnings.push(`${key}: expected finite number`);
    if (strict) throw new Error(`Invalid config field '${key}': expected finite number`);
    return null;
  }
  if (spec?.kind === 'integer' && !Number.isInteger(raw)) {
    warnings.push(`${key}: expected integer`);
    if (strict) throw new Error(`Invalid config field '${key}': expected integer`);
    return Math.round(clampNum(raw, min, max));
  }
  if (raw < min || raw > max) {
    warnings.push(`${key}: out of range [${min}, ${max}]`);
    if (strict) throw new Error(`Invalid config field '${key}': value ${raw} out of range [${min}, ${max}]`);
    return clampNum(raw, min, max);
  }
  return raw;
}

export interface ParseHudConfigOptions {
  readonly strict?: boolean;
  readonly defaultPreset?: PresetId;
}

export interface ParsedHudConfigResult {
  readonly config: HudConfig;
  readonly warnings: readonly string[];
}

export function parseHudConfig(raw: unknown, options: ParseHudConfigOptions = {}): ParsedHudConfigResult {
  const strict = options.strict === true;
  const fallbackPreset = options.defaultPreset ?? 'full';
  const warnings: string[] = [];

  if (raw === null || raw === undefined) {
    return { config: createDefaultHudConfig(fallbackPreset), warnings };
  }
  const clean = stripUnsafeKeys(raw);
  if (!isPlainObject(clean)) {
    if (strict) throw new Error('Invalid hud-config.json: root must be a JSON object');
    warnings.push('root: expected JSON object, using defaults');
    return { config: createDefaultHudConfig(fallbackPreset), warnings };
  }
  if (clean.v !== undefined && clean.v !== 1) {
    const desc = formatUnknownValue(clean.v);
    if (strict) throw new Error(`Unsupported hud-config.json version: ${desc}`);
    warnings.push(`v: unsupported version '${desc}'`);
  }

  let preset: PresetId = fallbackPreset;
  if (clean.preset !== undefined) {
    if (typeof clean.preset === 'string' && PRESET_ID_SET.has(clean.preset)) {
      preset = clean.preset as PresetId;
    } else {
      const desc = formatUnknownValue(clean.preset);
      warnings.push(`preset: unknown preset '${desc}'`);
      if (strict) throw new Error(`Unknown preset '${desc}'`);
    }
  }

  const base = createDefaultHudConfig(preset);
  let lines: readonly LineModuleId[] = base.lines;
  if (clean.lines !== undefined) {
    const parsed = parseEnumList<LineModuleId>(clean.lines, LINE_ID_SET, 'lines', strict, warnings);
    if (parsed !== null && parsed.length > 0) lines = parsed;
  }

  let segments: readonly InlineSegmentId[] = base.segments;
  if (clean.segments !== undefined) {
    const parsed = parseEnumList<InlineSegmentId>(clean.segments, SEGMENT_ID_SET, 'segments', strict, warnings);
    if (parsed !== null) segments = parsed;
  }

  let colorMode: ColorMode = base.colorMode;
  if (clean.colorMode !== undefined) {
    if (typeof clean.colorMode === 'string' && COLOR_MODE_SET.has(clean.colorMode)) {
      colorMode = clean.colorMode as ColorMode;
    } else {
      const desc = formatUnknownValue(clean.colorMode);
      warnings.push(`colorMode: invalid value '${desc}'`);
      if (strict) throw new Error(`Invalid colorMode '${desc}'`);
    }
  }

  let costCurrency: CostCurrency = base.costCurrency;
  if (clean.costCurrency !== undefined) {
    if (typeof clean.costCurrency === 'string' && CURRENCY_SET.has(clean.costCurrency)) {
      costCurrency = clean.costCurrency as CostCurrency;
    } else {
      const desc = formatUnknownValue(clean.costCurrency);
      warnings.push(`costCurrency: invalid value '${desc}'`);
      if (strict) throw new Error(`Invalid costCurrency '${desc}'`);
    }
  }

  const readBool = (key: 'showTitle' | 'osc8Links', fallback: boolean): boolean => {
    const val = clean[key];
    if (val === undefined) return fallback;
    if (typeof val === 'boolean') return val;
    warnings.push(`${key}: expected boolean`);
    if (strict) throw new Error(`Invalid config field '${key}': expected boolean`);
    return fallback;
  };

  const readNum = (
    key: 'usdToCnyRate' | 'maxItemsPerLine' | 'narrowBreakpoint' | 'refreshMs' | 'staleAfterSec',
    fallback: number,
  ): number => {
    if (clean[key] === undefined) return fallback;
    return parseBoundedNumber(clean[key], key, strict, warnings) ?? fallback;
  };

  return {
    config: {
      v: 1,
      preset,
      lines,
      segments,
      colorMode,
      showTitle: readBool('showTitle', base.showTitle),
      osc8Links: readBool('osc8Links', base.osc8Links),
      costCurrency,
      usdToCnyRate: readNum('usdToCnyRate', base.usdToCnyRate),
      maxItemsPerLine: readNum('maxItemsPerLine', base.maxItemsPerLine),
      narrowBreakpoint: readNum('narrowBreakpoint', base.narrowBreakpoint),
      refreshMs: readNum('refreshMs', base.refreshMs),
      staleAfterSec: readNum('staleAfterSec', base.staleAfterSec),
    },
    warnings,
  };
}

export type ConfigSetResult =
  | { readonly ok: true; readonly config: HudConfig }
  | { readonly ok: false; readonly error: string };

export function applyConfigSetAssignment(rawKey: string, rawValue: string, base: HudConfig): ConfigSetResult {
  const key = rawKey.trim() as ConfigFieldKey;
  const spec = CONFIG_FIELD_MAP.get(key);
  if (!spec) {
    const validKeys = [...CONFIG_FIELD_MAP.keys()].join(', ');
    return { ok: false, error: `Unknown config key '${rawKey}'. Valid keys: ${validKeys}` };
  }
  const value = rawValue.trim();
  if (key === 'preset') {
    if (!PRESET_ID_SET.has(value)) {
      return { ok: false, error: `Invalid preset '${value}'. Expected one of: ${PRESET_IDS.join(', ')}` };
    }
    const nextPreset = createDefaultHudConfig(value as PresetId);
    return {
      ok: true,
      config: {
        ...base,
        preset: nextPreset.preset,
        lines: nextPreset.lines,
        segments: nextPreset.segments,
        maxItemsPerLine: nextPreset.maxItemsPerLine,
      },
    };
  }
  if (spec.kind === 'boolean') {
    if (value !== 'true' && value !== 'false') {
      return { ok: false, error: `Invalid boolean for '${key}': expected 'true' or 'false'` };
    }
    return { ok: true, config: { ...cloneHudConfig(base), [key]: value === 'true' } };
  }
  if (spec.kind === 'enum') {
    if (!spec.options?.includes(value)) {
      return { ok: false, error: `Invalid value '${value}' for '${key}'. Expected: ${spec.options?.join(', ') ?? ''}` };
    }
    return { ok: true, config: { ...cloneHudConfig(base), [key]: value } };
  }
  if (spec.kind === 'enum-list') {
    const parts =
      value.length === 0
        ? []
        : value
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
    const allowed = new Set(spec.options ?? []);
    const unique: string[] = [];
    for (const part of parts) {
      if (!allowed.has(part)) {
        return { ok: false, error: `Invalid item '${part}' for '${key}'. Allowed: ${spec.options?.join(', ') ?? ''}` };
      }
      if (!unique.includes(part)) unique.push(part);
    }
    if (key === 'lines' && unique.length === 0) {
      return { ok: false, error: `Config key 'lines' requires at least one line module` };
    }
    return { ok: true, config: { ...cloneHudConfig(base), [key]: unique } };
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return { ok: false, error: `Invalid number '${value}' for '${key}'` };
  }
  if (spec.kind === 'integer' && !Number.isInteger(parsed)) {
    return { ok: false, error: `Expected integer for '${key}', got '${value}'` };
  }
  const min = spec.min ?? Number.NEGATIVE_INFINITY;
  const max = spec.max ?? Number.POSITIVE_INFINITY;
  if (parsed < min || parsed > max) {
    return { ok: false, error: `Value ${parsed} for '${key}' must be between ${min} and ${max}` };
  }
  return { ok: true, config: { ...cloneHudConfig(base), [key]: parsed } };
}

export interface ResolveEffectiveConfigOptions {
  readonly termWidth?: number;
  readonly detectedColorMode?: ResolvedColorMode;
  readonly presetOverride?: PresetId;
}

export function resolveEffectiveConfig(cfg: HudConfig, options: ResolveEffectiveConfigOptions = {}): EffectiveConfig {
  const base =
    options.presetOverride !== undefined
      ? {
          ...createDefaultHudConfig(options.presetOverride),
          colorMode: cfg.colorMode,
          showTitle: cfg.showTitle,
          osc8Links: cfg.osc8Links,
          costCurrency: cfg.costCurrency,
          usdToCnyRate: cfg.usdToCnyRate,
          narrowBreakpoint: cfg.narrowBreakpoint,
          refreshMs: cfg.refreshMs,
          staleAfterSec: cfg.staleAfterSec,
        }
      : cloneHudConfig(cfg);

  const rawWidth = options.termWidth;
  const termWidth = isFiniteNum(rawWidth) && rawWidth > 0 ? Math.floor(rawWidth) : DEFAULT_TERM_WIDTH;
  const isNarrow = termWidth < base.narrowBreakpoint;
  const lines = isNarrow ? selectNarrowLines(base.lines) : base.lines;
  const maxItemsPerLine = isNarrow ? Math.min(base.maxItemsPerLine, 2) : base.maxItemsPerLine;
  const resolvedColorMode: ResolvedColorMode =
    base.colorMode === 'auto' ? (options.detectedColorMode ?? 'ansi16') : base.colorMode;

  const segmentSet = new Set(base.segments);
  const collectors = new Set<CollectorId>();
  for (const lineId of lines) {
    const mod = LINE_MODULE_MAP.get(lineId);
    if (!mod) continue;
    for (const col of mod.requiredCollectors) {
      if (col === 'git' && !segmentSet.has('git')) continue;
      if (col === 'hooks' && lineId === 'identity' && !segmentSet.has('badges')) continue;
      collectors.add(col);
    }
  }
  if (base.showTitle) {
    collectors.add('sessionIndex');
  }

  return {
    ...base,
    lines,
    maxItemsPerLine,
    isNarrow,
    termWidth,
    resolvedColorMode,
    requiredCollectors: collectors,
  };
}
