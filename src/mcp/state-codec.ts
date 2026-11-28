/* @host-contract
 * Boundary decoder for Codex CLI MCP params._meta["com.openai/codex-statusline-state"]
 * (docs/host-contracts.md §1, verified against codex-cli 0.172.0 statusline.d.ts).
 */
import { isFiniteNum, isPlainObject, nonEmptyStr, stripUnsafeKeys } from '../domain/guards.ts';
import {
  createEmptySessionState,
  type AgentRunState,
  type RawCostMetrics,
  type RawQuotaWindow,
  type RawRateLimits,
  type RawTokenTotals,
  type SessionState,
} from '../domain/session-state.ts';
import { sanitizeTerminalLabel, truncatePlainChars } from '../domain/text.ts';

export const STATUSLINE_META_KEY: string = 'com.openai/codex-statusline-state';

function parseMcpQuotaWindow(raw: unknown): RawQuotaWindow | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.used_percent)) return null;
  return {
    usedPercent: raw.used_percent,
    windowMinutes: isFiniteNum(raw.window_minutes) ? raw.window_minutes : null,
    resetsAtSec: isFiniteNum(raw.resets_at) ? raw.resets_at : null,
  };
}

function parseMcpRateLimits(account: Record<string, unknown>, nowMs: number): RawRateLimits | null {
  const list = Array.isArray(account.rate_limits) ? account.rate_limits : [];
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const limitId = nonEmptyStr(item.limit_id);
    if (limitId !== undefined && limitId !== 'codex') continue;
    const primary = parseMcpQuotaWindow(item.primary_limit ?? item.primary);
    const secondary = parseMcpQuotaWindow(item.secondary_limit ?? item.secondary);
    if (primary === null && secondary === null) continue;
    return {
      limitId: 'codex',
      primary,
      secondary,
      observedAtMs: nowMs,
      isCrossSessionFallback: false,
    };
  }
  return null;
}

function parseRunState(raw: unknown): AgentRunState {
  if (typeof raw !== 'string') return 'ready';
  const low = raw.trim().toLowerCase();
  if (low === 'starting' || low === 'ready' || low === 'working' || low === 'waiting' || low === 'thinking') {
    return low;
  }
  return 'idle';
}

function parseTotalUsage(raw: unknown): RawTokenTotals | null {
  if (!isPlainObject(raw) || !isFiniteNum(raw.total_input_tokens)) return null;
  const inputTokens = Math.max(0, Math.round(raw.total_input_tokens));
  const cachedInputTokens = isFiniteNum(raw.cache_read_input_tokens)
    ? Math.max(0, Math.round(raw.cache_read_input_tokens))
    : 0;
  const cacheWriteInputTokens = isFiniteNum(raw.cache_write_input_tokens)
    ? Math.max(0, Math.round(raw.cache_write_input_tokens))
    : 0;
  const outputTokens = isFiniteNum(raw.output_tokens) ? Math.max(0, Math.round(raw.output_tokens)) : 0;
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens: 0,
    totalTokens: inputTokens + outputTokens,
  };
}

function parseHostCost(raw: unknown): RawCostMetrics | null {
  if (!isPlainObject(raw)) return null;
  const totalCostUsd = isFiniteNum(raw.total_cost_usd) && raw.total_cost_usd > 0 ? raw.total_cost_usd : null;
  const totalCredits = isFiniteNum(raw.total_credits) && raw.total_credits > 0 ? raw.total_credits : null;
  if (totalCostUsd === null && totalCredits === null) return null;
  return { totalCostUsd, totalCredits };
}

function sanitizePolicyLabel(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const clean = truncatePlainChars(raw, 24);
  return clean.length > 0 ? clean : null;
}

function parseApprovalPolicy(raw: unknown): string | null {
  const direct = nonEmptyStr(raw);
  if (direct !== undefined) return sanitizePolicyLabel(direct);
  if (isPlainObject(raw)) {
    return sanitizePolicyLabel(nonEmptyStr(raw.policy));
  }
  return null;
}

function parsePermissionsPolicy(raw: unknown): string | null {
  const direct = nonEmptyStr(raw);
  if (direct !== undefined) return sanitizePolicyLabel(direct);
  if (isPlainObject(raw)) {
    return sanitizePolicyLabel(nonEmptyStr(raw.display_name) ?? nonEmptyStr(raw.type));
  }
  return null;
}

export function decodeStatuslineState(rawMeta: unknown, nowMs: number): SessionState | null {
  if (!isPlainObject(rawMeta)) return null;
  const rawState = rawMeta[STATUSLINE_META_KEY];
  if (!isPlainObject(rawState)) return null;
  const clean = stripUnsafeKeys(rawState);
  if (!isPlainObject(clean)) return null;

  const app = isPlainObject(clean.app) ? clean.app : {};
  const account = isPlainObject(clean.account) ? clean.account : {};
  const thread = isPlainObject(clean.thread) ? clean.thread : {};
  const agent = isPlainObject(thread.agent) ? thread.agent : {};
  const modelObj = isPlainObject(thread.model) ? thread.model : {};
  const workspace = isPlainObject(thread.workspace) ? thread.workspace : {};
  const usage = isPlainObject(thread.usage) ? thread.usage : {};
  const ctxObj = isPlainObject(usage.context) ? usage.context : {};

  const cliVersion = nonEmptyStr(app.cli_version) ?? null;
  const threadId = nonEmptyStr(thread.id) ?? null;
  const threadTitle = nonEmptyStr(thread.name) !== undefined ? truncatePlainChars(String(thread.name), 80) : null;
  const cwd = nonEmptyStr(workspace.cwd) !== undefined ? sanitizeTerminalLabel(String(workspace.cwd)) : null;
  const model = nonEmptyStr(modelObj.display_name) ?? nonEmptyStr(modelObj.id) ?? null;
  const reasoningEffort = nonEmptyStr(modelObj.reasoning_level) ?? null;
  const serviceTier = nonEmptyStr(modelObj.service_tier_display_name) ?? nonEmptyStr(modelObj.service_tier) ?? null;

  const usedTokens = isFiniteNum(ctxObj.used_tokens) && ctxObj.used_tokens >= 0 ? Math.round(ctxObj.used_tokens) : null;
  const effectiveWindow =
    isFiniteNum(ctxObj.context_window_size) && ctxObj.context_window_size > 0
      ? Math.round(ctxObj.context_window_size)
      : null;
  const usedPercentage = isFiniteNum(ctxObj.used_percentage) ? ctxObj.used_percentage : null;

  const rateLimits = parseMcpRateLimits(account, nowMs);
  const tokenTotals = parseTotalUsage(usage.total);
  const cost = parseHostCost(usage.cost);

  const hasAnySignal =
    model !== null ||
    threadId !== null ||
    usedTokens !== null ||
    usedPercentage !== null ||
    rateLimits !== null ||
    cost !== null;
  if (!hasAnySignal) return null;

  return {
    ...createEmptySessionState('mcp'),
    cliVersion,
    threadId,
    threadTitle,
    cwd,
    runState: parseRunState(agent.state),
    model: model !== null ? truncatePlainChars(model, 48) : null,
    reasoningEffort: reasoningEffort !== null ? truncatePlainChars(reasoningEffort, 16) : null,
    serviceTier: serviceTier !== null ? truncatePlainChars(serviceTier, 20) : null,
    approvalPolicy: parseApprovalPolicy(thread.approval),
    sandboxPolicy: parsePermissionsPolicy(thread.permissions),
    context: {
      usedTokens,
      effectiveWindow,
      usedPercentage,
      compactionCount: 0,
    },
    tokenTotals,
    rateLimits,
    cost,
    updatedAtMs: nowMs,
  };
}
