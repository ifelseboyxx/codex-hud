import { clampNum, isFiniteNum } from './guards.ts';
import type { CostCurrency } from './schema.ts';
import type {
  RawContextUsage,
  RawCostMetrics,
  RawPerformanceMetrics,
  RawRequestUsageSample,
  RawTokenTotals,
} from './session-state.ts';

const CACHE_ANOMALY_MIN_INPUT_TOKENS = 10_000;
const CACHE_ANOMALY_DROP_PP = 25;
const CACHE_ANOMALY_MAX_IDLE_MS = 5 * 60 * 1000;
const DECODE_TPS_MIN_DURATION_MS = 200;
const DECODE_TPS_MIN_TOKENS = 16;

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

export function resolveContextTelemetry(raw: RawContextUsage): ResolvedContextTelemetry {
  const usedTokens = isFiniteNum(raw.usedTokens) && raw.usedTokens >= 0 ? Math.round(raw.usedTokens) : null;
  const effectiveWindow =
    isFiniteNum(raw.effectiveWindow) && raw.effectiveWindow > 0 ? Math.round(raw.effectiveWindow) : null;

  let usedPercent: number | null = null;
  if (usedTokens !== null && effectiveWindow !== null) {
    usedPercent = clampNum((usedTokens / effectiveWindow) * 100, 0, 100);
  } else if (isFiniteNum(raw.usedPercentage)) {
    usedPercent = clampNum(raw.usedPercentage, 0, 100);
  }

  return {
    usedTokens,
    effectiveWindow,
    usedPercent,
    compactionCount: Math.max(0, Math.floor(isFiniteNum(raw.compactionCount) ? raw.compactionCount : 0)),
  };
}

export function resolveCacheTelemetry(
  latest: RawRequestUsageSample | null,
  previous: RawRequestUsageSample | null,
  totals: RawTokenTotals | null,
): ResolvedCacheTelemetry {
  if (latest !== null && isFiniteNum(latest.inputTokens) && latest.inputTokens > 0) {
    const cached = isFiniteNum(latest.cachedInputTokens) ? Math.max(0, latest.cachedInputTokens) : 0;
    const hitPercent = clampNum((cached / latest.inputTokens) * 100, 0, 100);

    let anomalyDropPp: number | null = null;
    if (
      !latest.compactedSincePrev &&
      previous !== null &&
      latest.inputTokens >= CACHE_ANOMALY_MIN_INPUT_TOKENS &&
      previous.inputTokens >= CACHE_ANOMALY_MIN_INPUT_TOKENS
    ) {
      const sameModel = latest.model !== null && previous.model !== null && latest.model === previous.model;
      const withinIdleTtl =
        latest.timestampMs !== null &&
        previous.timestampMs !== null &&
        latest.timestampMs >= previous.timestampMs &&
        latest.timestampMs - previous.timestampMs <= CACHE_ANOMALY_MAX_IDLE_MS;
      if (sameModel && withinIdleTtl) {
        const prevCached = isFiniteNum(previous.cachedInputTokens) ? Math.max(0, previous.cachedInputTokens) : 0;
        const prevPct = clampNum((prevCached / previous.inputTokens) * 100, 0, 100);
        const drop = prevPct - hitPercent;
        if (drop > CACHE_ANOMALY_DROP_PP) {
          anomalyDropPp = Math.round(drop);
        }
      }
    }

    return {
      hitPercent,
      isCumulativeFallback: false,
      anomalyDropPp,
    };
  }

  if (totals !== null && isFiniteNum(totals.inputTokens) && totals.inputTokens > 0) {
    const cached = isFiniteNum(totals.cachedInputTokens) ? Math.max(0, totals.cachedInputTokens) : 0;
    return {
      hitPercent: clampNum((cached / totals.inputTokens) * 100, 0, 100),
      isCumulativeFallback: true,
      anomalyDropPp: null,
    };
  }

  return {
    hitPercent: null,
    isCumulativeFallback: false,
    anomalyDropPp: null,
  };
}

export function computeDecodeTokensPerSec(tokens: number | null, durationMs: number | null): number | null {
  if (!isFiniteNum(tokens) || !isFiniteNum(durationMs)) return null;
  if (durationMs < DECODE_TPS_MIN_DURATION_MS || tokens < DECODE_TPS_MIN_TOKENS) return null;
  const tps = tokens / (durationMs / 1000);
  return Number.isFinite(tps) && tps > 0 ? Math.round(tps * 10) / 10 : null;
}

export function resolvePerformanceTelemetry(
  perf: RawPerformanceMetrics,
  latest: RawRequestUsageSample | null,
  previous: RawRequestUsageSample | null,
  totals: RawTokenTotals | null,
): ResolvedPerformanceTelemetry {
  const cache = resolveCacheTelemetry(latest, previous, totals);
  const lastTurnTtftMs =
    isFiniteNum(perf.lastTurnTtftMs) && perf.lastTurnTtftMs >= 0 ? Math.round(perf.lastTurnTtftMs) : null;
  const fromSample = computeDecodeTokensPerSec(perf.decodeSampleTokens, perf.decodeSampleMs);
  const decodeTokensPerSec =
    fromSample ??
    (isFiniteNum(perf.decodeTokensPerSec) && perf.decodeTokensPerSec > 0
      ? Math.round(perf.decodeTokensPerSec * 10) / 10
      : null);

  return {
    cache,
    lastTurnTtftMs,
    decodeTokensPerSec,
  };
}

export function resolveCostTelemetry(
  cost: RawCostMetrics | null,
  currency: CostCurrency,
  usdToCnyRate: number,
): ResolvedCostTelemetry | null {
  if (cost === null) return null;
  const usd = isFiniteNum(cost.totalCostUsd) && cost.totalCostUsd >= 0 ? cost.totalCostUsd : null;
  const credits = isFiniteNum(cost.totalCredits) && cost.totalCredits >= 0 ? cost.totalCredits : null;

  if (usd !== null && usd > 0) {
    const rate = isFiniteNum(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : 7.2;
    const value = currency === 'cny' ? usd * rate : usd;
    const prefix = currency === 'cny' ? 'CNY ' : '$';
    const formatted = value < 0.01 ? `${prefix}${value.toFixed(4)}` : `${prefix}${value.toFixed(2)}`;
    return { formatted, totalCostUsd: usd, totalCredits: credits };
  }
  if (credits !== null && credits > 0) {
    const formatted = credits >= 100 ? `${Math.round(credits)} cr` : `${credits.toFixed(1)} cr`;
    return { formatted, totalCostUsd: usd, totalCredits: credits };
  }
  return null;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec > 0 ? `${mins}m${remSec}s` : `${mins}m`;
}

export function formatCountdownSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe === 0) return '0m';
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const mins = Math.floor((safe % 3_600) / 60);
  if (days > 0) return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
  return `${Math.max(1, mins)}m`;
}
