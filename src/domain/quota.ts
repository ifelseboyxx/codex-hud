import { clampNum, isFiniteNum } from './guards.ts';
import type { RawQuotaWindow, RawRateLimits } from './session-state.ts';

const MINUTES_PER_5H = 300;
const MINUTES_PER_7D = 10_080;
const MINUTES_PER_DAY = 1_440;
const MINUTES_PER_HOUR = 60;
const MIN_UTC_OFFSET_MINUTES = -840;
const MAX_UTC_OFFSET_MINUTES = 840;
const MAX_VALID_EPOCH_SEC = 10_000_000_000;

/** Resolves local UTC offset in minutes east of UTC at `atMs` (e.g. +480 for UTC+8). */
export type TimezoneOffsetResolver = (atMs: number) => number;

export interface ResolvedQuotaWindow {
  readonly key: 'primary' | 'secondary';
  readonly label: string;
  readonly usedPercent: number;
  readonly remainingPercent: number;
  readonly windowMinutes: number;
  readonly resetsAtSec: number | null;
  readonly resetLabel: string | null;
  readonly windowExpired: boolean;
}

export interface ResolvedQuotaState {
  readonly windows: readonly ResolvedQuotaWindow[];
  readonly isStale: boolean;
  readonly isCrossSessionFallback: boolean;
  readonly observedAtMs: number | null;
}

interface ShiftedUtcParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

function defaultUtcOffset(): number {
  return 0;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function resolveWindowSpec(
  key: 'primary' | 'secondary',
  windowMinutes: number | null,
): { readonly windowMinutes: number; readonly label: string } {
  const mins =
    isFiniteNum(windowMinutes) && windowMinutes > 0
      ? Math.round(windowMinutes)
      : key === 'primary'
        ? MINUTES_PER_5H
        : MINUTES_PER_7D;
  if (mins === MINUTES_PER_5H) return { windowMinutes: mins, label: '5h' };
  if (mins === MINUTES_PER_7D) return { windowMinutes: mins, label: '7d' };
  const label =
    mins % MINUTES_PER_DAY === 0
      ? `${mins / MINUTES_PER_DAY}d`
      : mins % MINUTES_PER_HOUR === 0
        ? `${mins / MINUTES_PER_HOUR}h`
        : `${mins}m`;
  return { windowMinutes: mins, label };
}

function toShiftedUtcParts(atMs: number, offsetMinutes: number): ShiftedUtcParts | null {
  const safeOffset = isFiniteNum(offsetMinutes)
    ? clampNum(Math.trunc(offsetMinutes), MIN_UTC_OFFSET_MINUTES, MAX_UTC_OFFSET_MINUTES)
    : 0;
  const shifted = new Date(atMs + safeOffset * 60_000);
  if (Number.isNaN(shifted.getTime())) return null;
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

function formatQuotaResetLabel(
  resetsAtSec: number,
  nowMs: number,
  utcOffsetMinutes: TimezoneOffsetResolver,
): string | null {
  if (!isFiniteNum(resetsAtSec) || resetsAtSec <= 0 || resetsAtSec > MAX_VALID_EPOCH_SEC) {
    return null;
  }
  const roundedResetMs = Math.round(resetsAtSec / 60) * 60_000;
  const resetParts = toShiftedUtcParts(roundedResetMs, utcOffsetMinutes(roundedResetMs));
  const nowParts = toShiftedUtcParts(nowMs, utcOffsetMinutes(nowMs));
  if (resetParts === null || nowParts === null) return null;

  const clock = `${pad2(resetParts.hour)}:${pad2(resetParts.minute)}`;
  const sameLocalDay =
    resetParts.year === nowParts.year && resetParts.month === nowParts.month && resetParts.day === nowParts.day;
  return sameLocalDay ? clock : `${pad2(resetParts.month)}-${pad2(resetParts.day)} ${clock}`;
}

function resolveSingleWindow(
  key: 'primary' | 'secondary',
  raw: RawQuotaWindow | null,
  nowMs: number,
  utcOffsetMinutes: TimezoneOffsetResolver,
): ResolvedQuotaWindow | null {
  if (raw === null || !isFiniteNum(raw.usedPercent)) return null;
  const spec = resolveWindowSpec(key, raw.windowMinutes);
  const usedPercent = clampNum(raw.usedPercent, 0, 100);
  const remainingPercent = clampNum(100 - usedPercent, 0, 100);
  const resetsAtSec =
    isFiniteNum(raw.resetsAtSec) && raw.resetsAtSec > 0 && raw.resetsAtSec <= MAX_VALID_EPOCH_SEC
      ? Math.floor(raw.resetsAtSec)
      : null;
  const nowSec = nowMs / 1000;
  const windowExpired = resetsAtSec !== null && resetsAtSec <= nowSec;
  const resetLabel =
    resetsAtSec !== null && !windowExpired ? formatQuotaResetLabel(resetsAtSec, nowMs, utcOffsetMinutes) : null;

  return {
    key,
    label: spec.label,
    usedPercent,
    remainingPercent,
    windowMinutes: spec.windowMinutes,
    resetsAtSec,
    resetLabel,
    windowExpired,
  };
}

export function resolveQuotaState(
  rateLimits: RawRateLimits | null,
  nowMs: number,
  staleAfterSec: number,
  utcOffsetMinutes: TimezoneOffsetResolver = defaultUtcOffset,
): ResolvedQuotaState | null {
  if (rateLimits === null) return null;
  const windows: ResolvedQuotaWindow[] = [];
  const primary = resolveSingleWindow('primary', rateLimits.primary, nowMs, utcOffsetMinutes);
  if (primary !== null) windows.push(primary);
  const secondary = resolveSingleWindow('secondary', rateLimits.secondary, nowMs, utcOffsetMinutes);
  if (secondary !== null) windows.push(secondary);
  if (windows.length === 0) return null;

  const ageSec = rateLimits.observedAtMs !== null ? (nowMs - rateLimits.observedAtMs) / 1000 : null;
  const isStale =
    rateLimits.isCrossSessionFallback || (ageSec !== null && Number.isFinite(ageSec) && ageSec >= staleAfterSec);

  return {
    windows,
    isStale,
    isCrossSessionFallback: rateLimits.isCrossSessionFallback,
    observedAtMs: rateLimits.observedAtMs,
  };
}
