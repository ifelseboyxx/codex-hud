import { clampNum, isFiniteNum } from './guards.ts';
import type { RawQuotaWindow, RawRateLimits } from './session-state.ts';

const WINDOW_5H_SEC = 18_000;
const SMOOTHING_FLOOR_5H_SEC = 1_800;
const SETTLING_ELAPSED_5H_SEC = 900;

const WINDOW_7D_SEC = 604_800;
const SMOOTHING_FLOOR_7D_SEC = 43_200;
const SETTLING_ELAPSED_7D_SEC = 21_600;

const MINUTES_PER_5H = 300;
const MINUTES_PER_7D = 10_080;
const MINUTES_PER_DAY = 1_440;
const MINUTES_PER_HOUR = 60;
const MAX_VALID_EPOCH_SEC = 10_000_000_000;

const SETTLING_MIN_USED_FRACTION = 0.1;
const IMMEDIATE_WARN_USED_FRACTION = 0.5;
const DEPLETING_PROJECTION_THRESHOLD = 1.05;
const FULL_QUOTA_PCT_THRESHOLD = 99.995;

export const URGENT_QUOTA_ETA_SEC: number = 1_800;

export type QuotaPaceStatus = 'settling' | 'on_track' | 'depleting' | 'depleted';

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
  readonly key: 'primary' | 'secondary';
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

interface WindowTimingSpec {
  readonly windowMinutes: number;
  readonly windowSec: number;
  readonly floorSec: number;
  readonly settlingSec: number;
  readonly label: string;
}

function resolveWindowTimingSpec(key: 'primary' | 'secondary', windowMinutes: number | null): WindowTimingSpec {
  const mins =
    isFiniteNum(windowMinutes) && windowMinutes > 0
      ? Math.round(windowMinutes)
      : key === 'primary'
        ? MINUTES_PER_5H
        : MINUTES_PER_7D;
  if (mins === MINUTES_PER_5H) {
    return {
      windowMinutes: mins,
      windowSec: WINDOW_5H_SEC,
      floorSec: SMOOTHING_FLOOR_5H_SEC,
      settlingSec: SETTLING_ELAPSED_5H_SEC,
      label: '5h',
    };
  }
  if (mins === MINUTES_PER_7D) {
    return {
      windowMinutes: mins,
      windowSec: WINDOW_7D_SEC,
      floorSec: SMOOTHING_FLOOR_7D_SEC,
      settlingSec: SETTLING_ELAPSED_7D_SEC,
      label: '7d',
    };
  }
  const windowSec = mins * 60;
  const label =
    mins % MINUTES_PER_DAY === 0
      ? `${mins / MINUTES_PER_DAY}d`
      : mins % MINUTES_PER_HOUR === 0
        ? `${mins / MINUTES_PER_HOUR}h`
        : `${mins}m`;
  return {
    windowMinutes: mins,
    windowSec,
    floorSec: Math.max(60, Math.round(windowSec * 0.1)),
    settlingSec: Math.max(60, Math.round(windowSec * 0.05)),
    label,
  };
}

export function formatRemainingQuotaPct(pct: number): FormattedQuotaPct {
  const clamped = clampNum(pct, 0, 100);
  if (clamped >= FULL_QUOTA_PCT_THRESHOLD) {
    return { text: '100%', isFull: true };
  }
  if (clamped >= 99) {
    return { text: '99%', isFull: false };
  }
  if (clamped > 0 && clamped < 1) {
    return { text: '<1%', isFull: false };
  }
  return { text: `${Math.round(clamped)}%`, isFull: false };
}

function computeQuotaPaceForecast(
  usedPercent: number,
  windowSec: number,
  remainingSec: number | null,
  floorSec: number,
  settlingSec: number,
): QuotaPaceForecast | null {
  if (!isFiniteNum(usedPercent) || !isFiniteNum(remainingSec) || remainingSec <= 0 || remainingSec >= windowSec) {
    return null;
  }
  const usedFraction = clampNum(usedPercent / 100, 0, 1);
  if (usedFraction <= 0) return null;
  const remainingFraction = 1 - usedFraction;
  const elapsedSec = Math.max(0, windowSec - remainingSec);

  if (remainingFraction <= 0) {
    return {
      status: 'depleted',
      windowSec,
      elapsedSec,
      remainingSec,
      usedFraction: 1,
      projectedEndUsed: 1,
      projectedRemainingPct: 0,
      etaToZeroSec: 0,
    };
  }

  const effectiveElapsedSec = Math.max(elapsedSec, floorSec);
  const burnRatePerSec = usedFraction / effectiveElapsedSec;
  const projectedEndUsed = usedFraction + burnRatePerSec * remainingSec;
  const projectedRemainingPct = Math.round((1 - projectedEndUsed) * 100);
  const etaToZeroSec =
    projectedEndUsed > 1.0 && burnRatePerSec > 0 ? Math.max(0, Math.round(remainingFraction / burnRatePerSec)) : null;

  const isSettling =
    usedFraction < IMMEDIATE_WARN_USED_FRACTION &&
    (elapsedSec < settlingSec || usedFraction < SETTLING_MIN_USED_FRACTION);
  const status: QuotaPaceStatus = isSettling
    ? 'settling'
    : projectedEndUsed >= DEPLETING_PROJECTION_THRESHOLD
      ? 'depleting'
      : 'on_track';

  return {
    status,
    windowSec,
    elapsedSec,
    remainingSec,
    usedFraction,
    projectedEndUsed,
    projectedRemainingPct,
    etaToZeroSec,
  };
}

function resolveSingleWindow(
  key: 'primary' | 'secondary',
  raw: RawQuotaWindow | null,
  nowMs: number,
): ResolvedQuotaWindow | null {
  if (raw === null || !isFiniteNum(raw.usedPercent)) return null;
  const spec = resolveWindowTimingSpec(key, raw.windowMinutes);
  const usedPercent = clampNum(raw.usedPercent, 0, 100);
  const remainingPercent = clampNum(100 - usedPercent, 0, 100);
  const resetsAtSec =
    isFiniteNum(raw.resetsAtSec) && raw.resetsAtSec > 0 && raw.resetsAtSec <= MAX_VALID_EPOCH_SEC
      ? Math.floor(raw.resetsAtSec)
      : null;
  const nowSec = nowMs / 1000;
  const windowExpired = resetsAtSec !== null && resetsAtSec <= nowSec;
  const remainingSeconds =
    resetsAtSec !== null ? (windowExpired ? 0 : Math.max(0, Math.floor(resetsAtSec - nowSec))) : null;
  const pace = windowExpired
    ? null
    : computeQuotaPaceForecast(usedPercent, spec.windowSec, remainingSeconds, spec.floorSec, spec.settlingSec);

  return {
    key,
    label: spec.label,
    usedPercent,
    remainingPercent,
    windowMinutes: spec.windowMinutes,
    resetsAtSec,
    remainingSeconds,
    windowExpired,
    pace,
  };
}

export function resolveQuotaState(
  rateLimits: RawRateLimits | null,
  nowMs: number,
  staleAfterSec: number,
): ResolvedQuotaState | null {
  if (rateLimits === null) return null;
  const windows: ResolvedQuotaWindow[] = [];
  const primary = resolveSingleWindow('primary', rateLimits.primary, nowMs);
  if (primary !== null) windows.push(primary);
  const secondary = resolveSingleWindow('secondary', rateLimits.secondary, nowMs);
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
