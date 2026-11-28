import { clampNum, isFiniteNum } from './guards.ts';
import type { RawQuotaWindow, RawRateLimits } from './session-state.ts';

const WINDOW_5H_SEC = 18_000;
const SMOOTHING_FLOOR_5H_SEC = 1_800;
const SETTLING_ELAPSED_5H_SEC = 900;

const WINDOW_7D_SEC = 604_800;
const SMOOTHING_FLOOR_7D_SEC = 43_200;
const SETTLING_ELAPSED_7D_SEC = 21_600;

const SETTLING_MIN_USED_FRACTION = 0.1;
const IMMEDIATE_WARN_USED_FRACTION = 0.5;
const DEPLETING_PROJECTION_THRESHOLD = 1.05;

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

interface WindowTimingSpec {
  readonly windowSec: number;
  readonly floorSec: number;
  readonly settlingSec: number;
  readonly label: string;
}

function resolveWindowTimingSpec(key: 'primary' | 'secondary', windowMinutes: number | null): WindowTimingSpec {
  const mins =
    isFiniteNum(windowMinutes) && windowMinutes > 0 ? Math.round(windowMinutes) : key === 'primary' ? 300 : 10_080;
  const windowSec = mins * 60;
  if (mins === 300) {
    return {
      windowSec: WINDOW_5H_SEC,
      floorSec: SMOOTHING_FLOOR_5H_SEC,
      settlingSec: SETTLING_ELAPSED_5H_SEC,
      label: '5h',
    };
  }
  if (mins === 10_080) {
    return {
      windowSec: WINDOW_7D_SEC,
      floorSec: SMOOTHING_FLOOR_7D_SEC,
      settlingSec: SETTLING_ELAPSED_7D_SEC,
      label: '7d',
    };
  }
  const label = mins % 1440 === 0 ? `${mins / 1440}d` : mins % 60 === 0 ? `${mins / 60}h` : `${mins}m`;
  return {
    windowSec,
    floorSec: Math.max(60, Math.round(windowSec * 0.1)),
    settlingSec: Math.max(60, Math.round(windowSec * 0.05)),
    label,
  };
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
  nowSec: number,
): ResolvedQuotaWindow | null {
  if (raw === null || !isFiniteNum(raw.usedPercent)) return null;
  const spec = resolveWindowTimingSpec(key, raw.windowMinutes);
  const usedPercent = clampNum(raw.usedPercent, 0, 100);
  const resetsAtSec = isFiniteNum(raw.resetsAtSec) ? Math.floor(raw.resetsAtSec) : null;
  const rawRemSec = resetsAtSec !== null ? resetsAtSec - nowSec : null;
  const windowExpired = rawRemSec !== null && rawRemSec <= 0;
  const remainingSeconds = rawRemSec !== null ? Math.max(0, Math.round(rawRemSec)) : null;
  const remainingPercent = clampNum(100 - usedPercent, 0, 100);
  const pace = windowExpired
    ? null
    : computeQuotaPaceForecast(usedPercent, spec.windowSec, remainingSeconds, spec.floorSec, spec.settlingSec);

  return {
    key,
    label: spec.label,
    usedPercent,
    remainingPercent,
    windowMinutes: Math.round(spec.windowSec / 60),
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
  const nowSec = nowMs / 1000;
  const windows: ResolvedQuotaWindow[] = [];
  const primary = resolveSingleWindow('primary', rateLimits.primary, nowSec);
  if (primary !== null) windows.push(primary);
  const secondary = resolveSingleWindow('secondary', rateLimits.secondary, nowSec);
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
