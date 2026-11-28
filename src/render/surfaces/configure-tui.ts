import { cloneHudConfig, createDefaultHudConfig, resolveEffectiveConfig } from '../../domain/config.ts';
import {
  COLOR_MODES,
  CONFIG_FIELD_MAP,
  COST_CURRENCIES,
  INLINE_SEGMENTS,
  LINE_MODULES,
  PRESETS,
  type HudConfig,
  type InlineSegmentId,
  type LineModuleId,
  type PresetId,
  type ResolvedColorMode,
} from '../../domain/schema.ts';
import { buildSnapshotViewModel } from '../../domain/view-model.ts';
import { getAnsiPalette, truncateToWidth } from '../ansi.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../preview-fixture.ts';
import { renderAnsiBar } from './ansi-bar.ts';

export type ConfigureTuiLevel = 'menu' | 'lines' | 'segments';

export interface ConfigureTuiState {
  readonly draft: HudConfig;
  readonly level: ConfigureTuiLevel;
  readonly cursor: number;
  readonly dirty: boolean;
  readonly statusMessage: string | null;
}

export type ConfigureTuiAction =
  | { readonly kind: 'continue'; readonly state: ConfigureTuiState }
  | { readonly kind: 'save'; readonly config: HudConfig }
  | { readonly kind: 'cancel' };

interface MenuRow {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

export function createConfigureTuiState(initial: HudConfig): ConfigureTuiState {
  return {
    draft: cloneHudConfig(initial),
    level: 'menu',
    cursor: 0,
    dirty: false,
    statusMessage: null,
  };
}

function buildMenuRows(cfg: HudConfig): MenuRow[] {
  return [
    { id: 'preset', label: 'Preset', value: cfg.preset, hint: 'Enter/Space to cycle preset' },
    { id: 'lines', label: 'Line Modules', value: cfg.lines.join(', '), hint: 'Enter to edit & reorder lines' },
    { id: 'segments', label: 'Inline Segments', value: cfg.segments.join(', '), hint: 'Enter to toggle segments' },
    { id: 'colorMode', label: 'Color Mode', value: cfg.colorMode, hint: 'Enter/Space to cycle' },
    { id: 'showTitle', label: 'Show Title', value: String(cfg.showTitle), hint: 'Enter/Space to toggle' },
    { id: 'osc8Links', label: 'OSC 8 Links', value: String(cfg.osc8Links), hint: 'Enter/Space to toggle' },
    { id: 'costCurrency', label: 'Cost Currency', value: cfg.costCurrency, hint: 'Enter/Space to toggle usd/cny' },
    {
      id: 'maxItemsPerLine',
      label: 'Max Items/Line',
      value: String(cfg.maxItemsPerLine),
      hint: 'Left/Right or Enter to adjust',
    },
  ];
}

function cycleInList<T>(list: readonly T[], current: T, delta: number): T {
  const idx = list.indexOf(current);
  const next = ((idx === -1 ? 0 : idx) + delta + list.length) % list.length;
  return list[next] ?? list[0]!;
}

function toggleLineModule(lines: readonly LineModuleId[], id: LineModuleId): LineModuleId[] {
  if (lines.includes(id)) {
    if (lines.length <= 1) return [...lines];
    return lines.filter((item) => item !== id);
  }
  return [...lines, id];
}

function moveLineModule(lines: readonly LineModuleId[], id: LineModuleId, delta: number): LineModuleId[] {
  const idx = lines.indexOf(id);
  if (idx === -1) return [...lines];
  const target = idx + delta;
  if (target < 0 || target >= lines.length) return [...lines];
  const copy = [...lines];
  const [moved] = copy.splice(idx, 1);
  if (moved !== undefined) copy.splice(target, 0, moved);
  return copy;
}

function toggleSegment(segments: readonly InlineSegmentId[], id: InlineSegmentId): InlineSegmentId[] {
  if (segments.includes(id)) return segments.filter((s) => s !== id);
  return [...segments, id];
}

export function reduceConfigureTuiKey(state: ConfigureTuiState, key: string): ConfigureTuiAction {
  if (key === '\x03') return { kind: 'cancel' };

  if (state.level !== 'menu' && (key === 'b' || key === 'B' || key === '\x1b')) {
    return {
      kind: 'continue',
      state: { ...state, level: 'menu', cursor: 0, statusMessage: null },
    };
  }
  if (state.level === 'menu' && (key === 'q' || key === 'Q' || key === '\x1b')) {
    return { kind: 'cancel' };
  }
  if (key === 's' || key === 'S') {
    return { kind: 'save', config: cloneHudConfig(state.draft) };
  }

  const maxIdx =
    state.level === 'menu'
      ? buildMenuRows(state.draft).length - 1
      : state.level === 'lines'
        ? LINE_MODULES.length - 1
        : INLINE_SEGMENTS.length - 1;

  if (key === 'j' || key === '\x1b[B') {
    return { kind: 'continue', state: { ...state, cursor: Math.min(maxIdx, state.cursor + 1) } };
  }
  if (key === 'k' || key === '\x1b[A') {
    return { kind: 'continue', state: { ...state, cursor: Math.max(0, state.cursor - 1) } };
  }

  if (state.level === 'lines') {
    const mod = LINE_MODULES[state.cursor];
    if (!mod) return { kind: 'continue', state };
    if (key === ' ' || key === '\r' || key === '\n') {
      const nextLines = toggleLineModule(state.draft.lines, mod.id);
      return {
        kind: 'continue',
        state: { ...state, draft: { ...state.draft, lines: nextLines }, dirty: true },
      };
    }
    if (key === '[' || key === '\x1b[D') {
      return {
        kind: 'continue',
        state: {
          ...state,
          draft: { ...state.draft, lines: moveLineModule(state.draft.lines, mod.id, -1) },
          dirty: true,
        },
      };
    }
    if (key === ']' || key === '\x1b[C') {
      return {
        kind: 'continue',
        state: {
          ...state,
          draft: { ...state.draft, lines: moveLineModule(state.draft.lines, mod.id, 1) },
          dirty: true,
        },
      };
    }
    return { kind: 'continue', state };
  }

  if (state.level === 'segments') {
    const seg = INLINE_SEGMENTS[state.cursor];
    if (!seg) return { kind: 'continue', state };
    if (key === ' ' || key === '\r' || key === '\n') {
      return {
        kind: 'continue',
        state: {
          ...state,
          draft: { ...state.draft, segments: toggleSegment(state.draft.segments, seg.id) },
          dirty: true,
        },
      };
    }
    return { kind: 'continue', state };
  }

  const row = buildMenuRows(state.draft)[state.cursor];
  if (!row) return { kind: 'continue', state };
  const isActivate = key === ' ' || key === '\r' || key === '\n';
  const delta = key === '\x1b[D' || key === 'h' ? -1 : key === '\x1b[C' || key === 'l' || isActivate ? 1 : 0;
  if (delta === 0) return { kind: 'continue', state };

  if (row.id === 'lines' && isActivate) {
    return { kind: 'continue', state: { ...state, level: 'lines', cursor: 0 } };
  }
  if (row.id === 'segments' && isActivate) {
    return { kind: 'continue', state: { ...state, level: 'segments', cursor: 0 } };
  }
  if (row.id === 'preset') {
    const ids: readonly PresetId[] = PRESETS.map((p) => p.id);
    const nextPreset = cycleInList(ids, state.draft.preset, delta);
    const def = createDefaultHudConfig(nextPreset);
    return {
      kind: 'continue',
      state: {
        ...state,
        draft: {
          ...state.draft,
          preset: def.preset,
          lines: def.lines,
          segments: def.segments,
          maxItemsPerLine: def.maxItemsPerLine,
        },
        dirty: true,
      },
    };
  }
  if (row.id === 'colorMode') {
    const next = cycleInList(COLOR_MODES, state.draft.colorMode, delta);
    return { kind: 'continue', state: { ...state, draft: { ...state.draft, colorMode: next }, dirty: true } };
  }
  if (row.id === 'showTitle') {
    return {
      kind: 'continue',
      state: { ...state, draft: { ...state.draft, showTitle: !state.draft.showTitle }, dirty: true },
    };
  }
  if (row.id === 'osc8Links') {
    return {
      kind: 'continue',
      state: { ...state, draft: { ...state.draft, osc8Links: !state.draft.osc8Links }, dirty: true },
    };
  }
  if (row.id === 'costCurrency') {
    const next = cycleInList(COST_CURRENCIES, state.draft.costCurrency, delta);
    return { kind: 'continue', state: { ...state, draft: { ...state.draft, costCurrency: next }, dirty: true } };
  }
  if (row.id === 'maxItemsPerLine') {
    const spec = CONFIG_FIELD_MAP.get('maxItemsPerLine');
    const min = spec?.min ?? 1;
    const max = spec?.max ?? 12;
    const nextVal = Math.max(min, Math.min(max, state.draft.maxItemsPerLine + delta));
    return { kind: 'continue', state: { ...state, draft: { ...state.draft, maxItemsPerLine: nextVal }, dirty: true } };
  }
  return { kind: 'continue', state };
}

export function renderConfigureTuiFrame(
  state: ConfigureTuiState,
  options: { readonly termWidth?: number; readonly detectedColorMode?: ResolvedColorMode } = {},
): string {
  const width = Math.max(48, options.termWidth ?? 100);
  const eff = resolveEffectiveConfig(state.draft, {
    termWidth: width,
    detectedColorMode: options.detectedColorMode ?? 'ansi16',
  });
  const p = getAnsiPalette(eff.resolvedColorMode);
  const out: string[] = [];

  const dirtyTag = state.dirty ? ` ${p.yellow}[modified]${p.reset}` : '';
  out.push(`${p.bold}${p.cyan}codex-hud configure${p.reset} ${p.gray}(${state.level})${p.reset}${dirtyTag}`);
  out.push(`${p.gray}${'─'.repeat(Math.min(width - 1, 90))}${p.reset}`);

  if (state.level === 'menu') {
    const rows = buildMenuRows(state.draft);
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (!row) continue;
      const prefix = i === state.cursor ? `${p.cyan}▸${p.reset}` : ' ';
      out.push(
        truncateToWidth(`${prefix} ${p.bold}${row.label}${p.reset}: ${p.white}${row.value}${p.reset}`, width - 1),
      );
    }
  } else if (state.level === 'lines') {
    for (let i = 0; i < LINE_MODULES.length; i += 1) {
      const mod = LINE_MODULES[i];
      if (!mod) continue;
      const prefix = i === state.cursor ? `${p.cyan}▸${p.reset}` : ' ';
      const pos = state.draft.lines.indexOf(mod.id);
      const check = pos >= 0 ? `${p.green}[#${pos + 1}]${p.reset}` : `${p.gray}[  ]${p.reset}`;
      out.push(truncateToWidth(`${prefix} ${check} ${mod.label} ${p.gray}- ${mod.description}${p.reset}`, width - 1));
    }
  } else {
    for (let i = 0; i < INLINE_SEGMENTS.length; i += 1) {
      const seg = INLINE_SEGMENTS[i];
      if (!seg) continue;
      const prefix = i === state.cursor ? `${p.cyan}▸${p.reset}` : ' ';
      const check = state.draft.segments.includes(seg.id) ? `${p.green}[x]${p.reset}` : `${p.gray}[ ]${p.reset}`;
      out.push(truncateToWidth(`${prefix} ${check} ${seg.label} ${p.gray}- ${seg.description}${p.reset}`, width - 1));
    }
  }

  out.push(`${p.gray}${'─'.repeat(Math.min(width - 1, 90))}${p.reset}`);
  out.push(`${p.bold}${p.gray}Live Preview:${p.reset}`);
  const previewVm = buildSnapshotViewModel(createPreviewSessionState(), eff, PREVIEW_FIXTURE_NOW_MS);
  const previewText = renderAnsiBar(previewVm);
  for (const line of previewText.split('\n')) {
    out.push(`  ${line}`);
  }
  out.push(`${p.gray}${'─'.repeat(Math.min(width - 1, 90))}${p.reset}`);
  if (state.statusMessage !== null) {
    out.push(`${p.yellow}${state.statusMessage}${p.reset}`);
  }
  const keysHint =
    state.level === 'menu'
      ? 'Keys: [Up/Down/j/k] move  [Enter/Space/Left/Right] edit  [s] save  [q/Esc] cancel'
      : 'Keys: [Up/Down/j/k] move  [Space/Enter] toggle  [Left/Right] reorder  [b/Esc] back  [s] save';
  out.push(truncateToWidth(`${p.gray}${keysHint}${p.reset}`, width - 1));
  return out.join('\n');
}
