import type { ResolvedColorMode } from '../domain/schema.ts';
import { sanitizeTerminalText } from '../domain/text.ts';

export const DEFAULT_TERM_WIDTH: number = 120;
const BAR_WIDTH = 10;

const ESC_CHAR = String.fromCharCode(0x1b);
const SAFE_ANSI_RE = new RegExp(`${ESC_CHAR}(?:\\[[0-9;]*m|\\]8;;[^\\x07${ESC_CHAR}]*${ESC_CHAR}\\\\)`, 'g');
const ZERO_WIDTH_CHAR_RE = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

export interface AnsiPalette {
  readonly reset: string;
  readonly bold: string;
  readonly dim: string;
  readonly cyan: string;
  readonly green: string;
  readonly yellow: string;
  readonly red: string;
  readonly magenta: string;
  readonly blue: string;
  readonly white: string;
  readonly gray: string;
}

const NONE_PALETTE: AnsiPalette = {
  reset: '',
  bold: '',
  dim: '',
  cyan: '',
  green: '',
  yellow: '',
  red: '',
  magenta: '',
  blue: '',
  white: '',
  gray: '',
};

const ANSI16_PALETTE: AnsiPalette = {
  reset: `${ESC_CHAR}[0m`,
  bold: `${ESC_CHAR}[1m`,
  dim: `${ESC_CHAR}[2m`,
  cyan: `${ESC_CHAR}[96m`,
  green: `${ESC_CHAR}[92m`,
  yellow: `${ESC_CHAR}[93m`,
  red: `${ESC_CHAR}[91m`,
  magenta: `${ESC_CHAR}[95m`,
  blue: `${ESC_CHAR}[94m`,
  white: `${ESC_CHAR}[97m`,
  gray: `${ESC_CHAR}[90m`,
};

const TRUECOLOR_PALETTE: AnsiPalette = {
  reset: `${ESC_CHAR}[0m`,
  bold: `${ESC_CHAR}[1m`,
  dim: `${ESC_CHAR}[2m`,
  cyan: `${ESC_CHAR}[38;2;56;189;248m`,
  green: `${ESC_CHAR}[38;2;74;222;128m`,
  yellow: `${ESC_CHAR}[38;2;250;204;21m`,
  red: `${ESC_CHAR}[38;2;248;113;113m`,
  magenta: `${ESC_CHAR}[38;2;192;132;252m`,
  blue: `${ESC_CHAR}[38;2;96;165;250m`,
  white: `${ESC_CHAR}[38;2;241;245;249m`,
  gray: `${ESC_CHAR}[38;2;148;163;184m`,
};

export function getAnsiPalette(mode: ResolvedColorMode): AnsiPalette {
  if (mode === 'none') return NONE_PALETTE;
  if (mode === 'truecolor') return TRUECOLOR_PALETTE;
  return ANSI16_PALETTE;
}

export function stripAnsi(text: string): string {
  if (!text.includes('\n')) return sanitizeTerminalText(text);
  return text
    .split('\n')
    .map((line) => sanitizeTerminalText(line))
    .join('\n');
}

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
      (cp >= 0x3250 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4c6) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1b000 && cp <= 0x1b2ff) ||
      (cp >= 0x1f000 && cp <= 0x3fffd))
  );
}

function charDisplayWidth(ch: string): number {
  if (ZERO_WIDTH_CHAR_RE.test(ch)) return 0;
  return isWideCodePoint(ch.codePointAt(0) ?? 0) ? 2 : 1;
}

export function visibleLen(text: string): number {
  const plain = stripAnsi(text);
  let cols = 0;
  for (const ch of plain) {
    cols += charDisplayWidth(ch);
  }
  return cols;
}

export function truncateToWidth(text: string, maxCols: number): string {
  const limit = Math.floor(maxCols);
  if (!Number.isFinite(limit) || limit <= 0) return '';
  const plain = stripAnsi(text);
  const onlySafeEscapes = text.replace(SAFE_ANSI_RE, '') === plain;
  if (visibleLen(plain) <= limit) return onlySafeEscapes ? text : plain;
  if (limit === 1) return '…';
  let out = '';
  let cols = 0;
  for (const ch of plain) {
    const w = charDisplayWidth(ch);
    if (w === 0) {
      if (out.length > 0) out += ch;
      continue;
    }
    if (cols + w > limit - 1) break;
    out += ch;
    cols += w;
  }
  return `${out}…`;
}

export function usedPctColor(pct: number, palette: AnsiPalette): string {
  if (pct >= 80) return palette.red;
  if (pct >= 50) return palette.yellow;
  return palette.cyan;
}

export function remainingPctColor(pct: number, palette: AnsiPalette): string {
  if (pct < 20) return palette.red;
  if (pct < 50) return palette.yellow;
  return palette.green;
}

export interface ProgressBarCells {
  readonly clampedPercent: number;
  readonly filledText: string;
  readonly emptyText: string;
}

export function computeProgressBarCells(pct: number): ProgressBarCells {
  const clampedPercent = Math.max(0, Math.min(100, pct));
  let filledCells = Math.round((clampedPercent / 100) * BAR_WIDTH);
  if (clampedPercent > 0 && filledCells === 0) filledCells = 1;
  const emptyCells = Math.max(0, BAR_WIDTH - filledCells);
  return {
    clampedPercent,
    filledText: '█'.repeat(filledCells),
    emptyText: '░'.repeat(emptyCells),
  };
}

export function renderProgressBar(cells: ProgressBarCells, palette: AnsiPalette): string {
  const color = usedPctColor(cells.clampedPercent, palette);
  const filledPart = cells.filledText.length > 0 ? `${color}${cells.filledText}` : '';
  const emptyPart = cells.emptyText.length > 0 ? `${palette.gray}${cells.emptyText}` : '';
  return filledPart.length > 0 || emptyPart.length > 0 ? `${filledPart}${emptyPart}${palette.reset}` : '';
}
