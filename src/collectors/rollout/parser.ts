/* @host-contract
 * Streaming field-allowlist parser for Codex CLI rollout JSONL (docs/host-contracts.md §3).
 * Extracts strictly scalar counters, timestamps, and sanitized identifiers; raw prompts,
 * tool_input, tool_response, file diffs, and assistant text are discarded immediately per line.
 */
import { isFiniteNum, isPlainObject, isSafeObjectKey, nonEmptyStr, parseIsoTimestampMs } from '../../domain/guards.ts';
import type { ActivityItemStatus, RawRequestUsageSample, RawTokenTotals } from '../../domain/session-state.ts';
import { computeDecodeTokensPerSec } from '../../domain/telemetry.ts';
import { truncatePlainChars } from '../../domain/text.ts';
import { extractImplicitSkillsFromParsedCmd, extractInjectedSkillName } from './skills.ts';
import {
  addUniqueCatalogEntry,
  extractMcpServerFromToolKey,
  normalizeRolloutStatus,
  parseDurationFieldMs,
  parseQuotaWindowObj,
  parseTokenUsageObj,
  pushBoundedItem,
  type RolloutAccumulator,
} from './types.ts';

const MAX_ROLLOUT_LINE_BYTES = 256 * 1024;
const MAX_RETAINED_TOOLS = 64;
const MAX_RETAINED_MCPS = 64;
const MAX_RETAINED_SKILLS = 64;
const MAX_RETAINED_AGENTS = 32;
const MAX_LOADED_CATALOG = 64;

const COLLAB_TOOL_NAMES: ReadonlySet<string> = new Set([
  'spawn_agent',
  'wait_agent',
  'wait',
  'send_message',
  'followup_task',
  'interrupt_agent',
  'list_agents',
  'close_agent',
]);

function recordRequestUsageSample(acc: RolloutAccumulator, usage: RawTokenTotals, tsMs: number | null): void {
  if (usage.inputTokens === 0 && acc.pendingCompactionSentinel) {
    acc.compactedSinceLastNonZero = true;
    return;
  }
  if (usage.inputTokens <= 0) {
    acc.contextUsedTokens = usage.inputTokens;
    return;
  }
  acc.pendingCompactionSentinel = false;
  acc.contextUsedTokens = usage.inputTokens;

  const nextSample: RawRequestUsageSample = {
    inputTokens: usage.inputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    timestampMs: tsMs,
    model: acc.model,
    compactedSincePrev: acc.compactedSinceLastNonZero,
  };
  const prev = acc.latestRequestUsage;
  const isDuplicate =
    prev !== null &&
    prev.inputTokens === nextSample.inputTokens &&
    prev.cachedInputTokens === nextSample.cachedInputTokens &&
    prev.timestampMs !== null &&
    nextSample.timestampMs !== null &&
    Math.abs(nextSample.timestampMs - prev.timestampMs) <= 200;
  if (!isDuplicate) {
    acc.previousRequestUsage = prev;
    acc.latestRequestUsage = nextSample;
    acc.compactedSinceLastNonZero = false;
  }
}

function formatPolicyLabel(raw: unknown): string | null {
  if (typeof raw === 'string') return truncatePlainChars(raw, 24);
  if (isPlainObject(raw)) {
    const kind = nonEmptyStr(raw.type) ?? nonEmptyStr(raw.mode);
    if (kind !== undefined) return truncatePlainChars(kind, 24);
  }
  return null;
}

function applyWorldState(acc: RolloutAccumulator, payload: Record<string, unknown>): void {
  const state = isPlainObject(payload.state) ? payload.state : payload;
  for (const mapVal of [state.tools, state.top_level_tools]) {
    if (isPlainObject(mapVal)) {
      for (const key of Object.keys(mapVal)) {
        const srv = extractMcpServerFromToolKey(key);
        if (srv !== null) addUniqueCatalogEntry(acc.loadedMcpServers, srv, MAX_LOADED_CATALOG);
      }
    } else if (Array.isArray(mapVal)) {
      for (const item of mapVal) {
        const key = typeof item === 'string' ? item : isPlainObject(item) ? nonEmptyStr(item.name) : undefined;
        if (key !== undefined) {
          const srv = extractMcpServerFromToolKey(key);
          if (srv !== null) addUniqueCatalogEntry(acc.loadedMcpServers, srv, MAX_LOADED_CATALOG);
        }
      }
    }
  }

  const hostSkills = state.host_skills;
  if (isPlainObject(hostSkills) && typeof hostSkills.body === 'string') {
    const skillNameRe = /^- ([A-Za-z0-9._-]{1,48}):/gm;
    let m = skillNameRe.exec(hostSkills.body);
    while (m !== null && acc.loadedSkills.length < MAX_LOADED_CATALOG) {
      if (m[1]) addUniqueCatalogEntry(acc.loadedSkills, m[1], MAX_LOADED_CATALOG);
      m = skillNameRe.exec(hostSkills.body);
    }
  } else if (Array.isArray(hostSkills)) {
    for (const item of hostSkills) {
      if (isPlainObject(item) && typeof item.name === 'string') {
        addUniqueCatalogEntry(acc.loadedSkills, item.name, MAX_LOADED_CATALOG);
      }
    }
  }
}

const EXPLICIT_MIRROR_DEDUP_MS = 2_000;
const EXPLICIT_FOLLOWUP_READ_DEDUP_MS = 60_000;

interface ExplicitOriginRecord {
  readonly origin: 'user' | 'injected';
  readonly tsMs: number | null;
}

const lastExplicitOriginByAcc = new WeakMap<RolloutAccumulator, Map<string, ExplicitOriginRecord>>();

function recordSkillUse(
  acc: RolloutAccumulator,
  rawName: string,
  source: 'explicit' | 'implicit',
  tsMs: number | null,
  explicitOrigin?: 'user' | 'injected',
): void {
  const name = truncatePlainChars(rawName, 48);
  if (name.length === 0 || !isSafeObjectKey(name)) return;
  const existing = Object.hasOwn(acc.skills, name) ? acc.skills[name] : undefined;
  if (!existing && Object.keys(acc.skills).length >= MAX_RETAINED_SKILLS) return;

  if (source === 'explicit' && explicitOrigin !== undefined) {
    let originMap = lastExplicitOriginByAcc.get(acc);
    if (!originMap) {
      originMap = new Map();
      lastExplicitOriginByAcc.set(acc, originMap);
    }
    const prevOrigin = originMap.get(name);
    if (
      prevOrigin !== undefined &&
      prevOrigin.origin !== explicitOrigin &&
      (tsMs === null || prevOrigin.tsMs === null || Math.abs(tsMs - prevOrigin.tsMs) <= EXPLICIT_MIRROR_DEDUP_MS)
    ) {
      return;
    }
    originMap.set(name, { origin: explicitOrigin, tsMs });
  }

  const suppressRedundantRead =
    source === 'implicit' &&
    existing?.source === 'explicit' &&
    (tsMs === null ||
      existing.lastUsedAtMs === null ||
      Math.abs(tsMs - existing.lastUsedAtMs) <= EXPLICIT_FOLLOWUP_READ_DEDUP_MS);

  acc.skills[name] = {
    name,
    source: existing?.source === 'explicit' ? 'explicit' : source,
    invokedCount: suppressRedundantRead ? existing.invokedCount : (existing?.invokedCount ?? 0) + 1,
    lastUsedAtMs: tsMs ?? existing?.lastUsedAtMs ?? null,
  };
}

function extractSafeCmdTarget(parsedCmd: unknown): string | null {
  if (!Array.isArray(parsedCmd) || parsedCmd.length === 0) return null;
  const first = parsedCmd[0];
  if (!isPlainObject(first)) return null;
  const rawPath = nonEmptyStr(first.path);
  if (rawPath !== undefined) {
    const base = rawPath.replace(/\\/g, '/').split('/').pop() ?? '';
    return base.length > 0 ? truncatePlainChars(base, 40) : null;
  }
  const actType = nonEmptyStr(first.type);
  if (actType === undefined || actType.toLowerCase() === 'unknown') return null;
  return truncatePlainChars(actType, 24);
}

function applyItemCompleted(acc: RolloutAccumulator, payload: Record<string, unknown>, tsMs: number | null): void {
  const item = isPlainObject(payload.item) ? payload.item : null;
  if (item === null) return;
  const itemType = nonEmptyStr(item.type);
  if (itemType === undefined) return;
  const startedMs = isFiniteNum(payload.started_at_ms) ? payload.started_at_ms : null;
  const completedMs = isFiniteNum(payload.completed_at_ms) ? payload.completed_at_ms : tsMs;
  const durationMs = parseDurationFieldMs(item.duration, startedMs, completedMs);
  const id = nonEmptyStr(item.id) ?? `${itemType}-${completedMs ?? 0}`;

  if (itemType === 'ContextCompaction') {
    acc.pendingCompactionSentinel = true;
    acc.compactedSinceLastNonZero = true;
    return;
  }
  if (itemType === 'AgentMessage') {
    const tokens = isFiniteNum(payload.content_token_count)
      ? payload.content_token_count
      : isFiniteNum(item.content_token_count)
        ? item.content_token_count
        : null;
    if (tokens !== null && startedMs !== null && completedMs !== null) {
      const dur = completedMs - startedMs;
      const tps = computeDecodeTokensPerSec(tokens, dur);
      if (tps !== null) {
        acc.decodeTokensPerSec = tps;
        acc.decodeSampleTokens = Math.round(tokens);
        acc.decodeSampleMs = Math.round(dur);
      }
    }
    return;
  }
  if (itemType === 'CommandExecution') {
    const status = normalizeRolloutStatus(item.status);
    const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
    const exitCode = isFiniteNum(item.exit_code) ? item.exit_code : null;
    if (rawStatus === 'completed' && (exitCode === null || exitCode === 0)) {
      for (const skillName of extractImplicitSkillsFromParsedCmd(item.parsed_cmd, MAX_RETAINED_SKILLS)) {
        recordSkillUse(acc, skillName, 'implicit', completedMs);
      }
    }
    pushBoundedItem(
      acc.completedTools,
      {
        id,
        name: 'exec',
        target: extractSafeCmdTarget(item.parsed_cmd),
        status,
        startedAtMs: startedMs,
        completedAtMs: completedMs,
        durationMs,
      },
      MAX_RETAINED_TOOLS,
    );
    return;
  }
  if (
    itemType === 'FileChange' ||
    itemType === 'Extension' ||
    itemType === 'ImageView' ||
    itemType === 'ImageGeneration'
  ) {
    const name =
      itemType === 'FileChange'
        ? 'apply_patch'
        : itemType === 'Extension'
          ? (nonEmptyStr(item.kind) ?? 'extension')
          : itemType;
    pushBoundedItem(
      acc.completedTools,
      {
        id,
        name: truncatePlainChars(name, 32),
        target: null,
        status: itemType === 'FileChange' ? normalizeRolloutStatus(item.status) : 'completed',
        startedAtMs: startedMs,
        completedAtMs: completedMs,
        durationMs,
      },
      MAX_RETAINED_TOOLS,
    );
    return;
  }
  if (itemType === 'McpToolCall') {
    const server = truncatePlainChars(nonEmptyStr(item.server) ?? 'mcp', 40);
    const tool = truncatePlainChars(nonEmptyStr(item.tool) ?? 'call', 40);
    addUniqueCatalogEntry(acc.loadedMcpServers, server, MAX_LOADED_CATALOG);
    pushBoundedItem(
      acc.completedMcps,
      {
        id,
        server,
        tool,
        status: normalizeRolloutStatus(item.status),
        startedAtMs: startedMs,
        completedAtMs: completedMs,
        durationMs,
      },
      MAX_RETAINED_MCPS,
    );
    return;
  }
  if (itemType === 'UserMessage') {
    const inputs = Array.isArray(item.content) ? item.content : Array.isArray(item.inputs) ? item.inputs : [];
    for (const part of inputs) {
      if (isPlainObject(part) && part.type === 'skill' && typeof part.name === 'string') {
        recordSkillUse(acc, part.name, 'explicit', completedMs, 'user');
      }
    }
    return;
  }
  if (itemType === 'SubAgentActivity') {
    const agentThreadId = nonEmptyStr(item.agent_thread_id);
    if (agentThreadId === undefined) return;
    const rawPath = nonEmptyStr(item.agent_path) ?? agentThreadId.slice(0, 12);
    const shortName = rawPath.split('/').filter(Boolean).pop() ?? rawPath;
    const kind = nonEmptyStr(item.kind) ?? 'started';
    const status: ActivityItemStatus =
      kind === 'completed' ? 'completed' : kind === 'interrupted' ? 'interrupted' : 'running';
    if (!acc.agents[agentThreadId] && Object.keys(acc.agents).length >= MAX_RETAINED_AGENTS) return;
    acc.agents[agentThreadId] = {
      threadId: agentThreadId,
      name: truncatePlainChars(shortName, 40),
      role: acc.agents[agentThreadId]?.role ?? null,
      model: nonEmptyStr(item.model) ?? acc.agents[agentThreadId]?.model ?? null,
      reasoningEffort: nonEmptyStr(item.reasoning_effort) ?? acc.agents[agentThreadId]?.reasoningEffort ?? null,
      status,
      updatedAtMs: completedMs ?? tsMs,
    };
    return;
  }
  if (itemType === 'CollabAgentToolCall' && isPlainObject(item.agents_states)) {
    for (const [tid, stObj] of Object.entries(item.agents_states)) {
      if (!isPlainObject(stObj)) continue;
      const prev = acc.agents[tid];
      if (!prev && Object.keys(acc.agents).length >= MAX_RETAINED_AGENTS) continue;
      acc.agents[tid] = {
        threadId: tid,
        name: prev?.name ?? tid.slice(0, 12),
        role: prev?.role ?? null,
        model: prev?.model ?? null,
        reasoningEffort: prev?.reasoningEffort ?? null,
        status: normalizeRolloutStatus(stObj.status),
        updatedAtMs: completedMs ?? tsMs,
      };
    }
  }
}

function applyResponseItem(acc: RolloutAccumulator, payload: Record<string, unknown>, tsMs: number | null): void {
  const pType = nonEmptyStr(payload.type);
  if (pType === 'custom_tool_call' || pType === 'function_call') {
    const callId = nonEmptyStr(payload.call_id) ?? nonEmptyStr(payload.id);
    const rawName = nonEmptyStr(payload.name);
    if (callId === undefined || rawName === undefined) return;
    const ns = nonEmptyStr(payload.namespace) ?? '';
    if (ns === 'collaboration' || COLLAB_TOOL_NAMES.has(rawName)) return;
    const mcpServer = extractMcpServerFromToolKey(ns.length > 0 ? ns : rawName);
    if (mcpServer !== null) {
      addUniqueCatalogEntry(acc.loadedMcpServers, mcpServer, MAX_LOADED_CATALOG);
      acc.openCalls[callId] = {
        id: callId,
        kind: 'mcp',
        name: truncatePlainChars(rawName, 40),
        server: mcpServer,
        startedAtMs: tsMs ?? 0,
      };
    } else {
      acc.openCalls[callId] = {
        id: callId,
        kind: 'tool',
        name: truncatePlainChars(rawName, 40),
        server: null,
        startedAtMs: tsMs ?? 0,
      };
    }
    return;
  }
  if (pType === 'custom_tool_call_output' || pType === 'function_call_output') {
    const callId = nonEmptyStr(payload.call_id);
    if (callId !== undefined) delete acc.openCalls[callId];
    return;
  }
  if (pType === 'message' && payload.role === 'user' && Array.isArray(payload.content)) {
    for (const part of payload.content) {
      if (!isPlainObject(part) || typeof part.text !== 'string') continue;
      const skillName = extractInjectedSkillName(part.text);
      if (skillName !== null) recordSkillUse(acc, skillName, 'explicit', tsMs, 'injected');
    }
  }
}

function applyRateLimits(acc: RolloutAccumulator, rawRl: unknown, tsMs: number | null): void {
  if (!isPlainObject(rawRl)) return;
  const limitId = nonEmptyStr(rawRl.limit_id);
  if (limitId !== undefined && limitId !== 'codex') return;
  const primary = parseQuotaWindowObj(rawRl.primary);
  const secondary = parseQuotaWindowObj(rawRl.secondary);
  if (primary === null && secondary === null) return;
  acc.rateLimits = {
    limitId: 'codex',
    primary: primary ?? acc.rateLimits?.primary ?? null,
    secondary: secondary ?? acc.rateLimits?.secondary ?? null,
    observedAtMs: tsMs ?? acc.rateLimits?.observedAtMs ?? null,
    isCrossSessionFallback: false,
  };
}

function applyEventMsg(acc: RolloutAccumulator, payload: Record<string, unknown>, tsMs: number | null): void {
  const evType = nonEmptyStr(payload.type);
  if (evType === 'task_started') {
    acc.runState = 'working';
    if (isFiniteNum(payload.model_context_window) && payload.model_context_window > 0) {
      acc.effectiveContextWindow = Math.round(payload.model_context_window);
    }
    return;
  }
  if (evType === 'task_complete') {
    acc.runState = 'ready';
    acc.openCalls = Object.create(null) as RolloutAccumulator['openCalls'];
    if (isFiniteNum(payload.time_to_first_token_ms) && payload.time_to_first_token_ms >= 0) {
      acc.lastTurnTtftMs = Math.round(payload.time_to_first_token_ms);
    }
    return;
  }
  if (evType === 'turn_aborted') {
    acc.runState = 'ready';
    acc.openCalls = Object.create(null) as RolloutAccumulator['openCalls'];
    return;
  }
  if (evType === 'token_count') {
    applyRateLimits(acc, payload.rate_limits, tsMs);
    if (isPlainObject(payload.info)) {
      if (isFiniteNum(payload.info.model_context_window) && payload.info.model_context_window > 0) {
        acc.effectiveContextWindow = Math.round(payload.info.model_context_window);
      }
      const total = parseTokenUsageObj(payload.info.total_token_usage);
      if (total !== null) acc.tokenTotals = total;
      const last = parseTokenUsageObj(payload.info.last_token_usage);
      if (last !== null) recordRequestUsageSample(acc, last, tsMs);
    }
    return;
  }
  if (evType === 'item_completed') {
    applyItemCompleted(acc, payload, tsMs);
  }
}

export function foldRolloutJsonLine(acc: RolloutAccumulator, line: string): void {
  if (line.length === 0 || Buffer.byteLength(line, 'utf8') > MAX_ROLLOUT_LINE_BYTES) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  if (!isPlainObject(parsed)) return;
  const topType = nonEmptyStr(parsed.type);
  if (topType === undefined) return;
  const tsMs = parseIsoTimestampMs(parsed.timestamp);
  if (tsMs !== null) {
    acc.updatedAtMs = tsMs;
    if (acc.sessionStartedAtMs === null) acc.sessionStartedAtMs = tsMs;
  }

  const payload = isPlainObject(parsed.payload) ? parsed.payload : parsed;
  if (topType === 'session_meta') {
    acc.threadId = nonEmptyStr(payload.id) ?? nonEmptyStr(payload.session_id) ?? acc.threadId;
    acc.cwd = nonEmptyStr(payload.cwd) ?? acc.cwd;
    acc.cliVersion = nonEmptyStr(payload.cli_version) ?? acc.cliVersion;
    const metaStartMs = parseIsoTimestampMs(payload.timestamp) ?? tsMs;
    if (metaStartMs !== null) acc.sessionStartedAtMs = metaStartMs;
  } else if (topType === 'turn_context') {
    acc.model = nonEmptyStr(payload.model) ?? acc.model;
    acc.reasoningEffort = nonEmptyStr(payload.effort) ?? acc.reasoningEffort;
    acc.cwd = nonEmptyStr(payload.cwd) ?? acc.cwd;
    acc.approvalPolicy = formatPolicyLabel(payload.approval_policy) ?? acc.approvalPolicy;
    acc.sandboxPolicy = formatPolicyLabel(payload.sandbox_policy) ?? acc.sandboxPolicy;
    if (isPlainObject(payload.collaboration_mode)) {
      acc.collaborationMode = nonEmptyStr(payload.collaboration_mode.mode) ?? acc.collaborationMode;
    }
  } else if (topType === 'thread_settings_applied') {
    const settings = isPlainObject(payload.thread_settings) ? payload.thread_settings : payload;
    acc.model = nonEmptyStr(settings.model) ?? acc.model;
    acc.reasoningEffort = nonEmptyStr(settings.reasoning_effort) ?? acc.reasoningEffort;
    acc.serviceTier = nonEmptyStr(settings.service_tier) ?? acc.serviceTier;
    acc.approvalPolicy = formatPolicyLabel(settings.approval_policy) ?? acc.approvalPolicy;
    acc.sandboxPolicy = formatPolicyLabel(settings.sandbox_policy) ?? acc.sandboxPolicy;
    if (isPlainObject(settings.collaboration_mode)) {
      acc.collaborationMode = nonEmptyStr(settings.collaboration_mode.mode) ?? acc.collaborationMode;
    }
  } else if (topType === 'world_state') {
    applyWorldState(acc, payload);
  } else if (topType === 'compacted') {
    acc.compactionCount += 1;
    acc.pendingCompactionSentinel = true;
    acc.compactedSinceLastNonZero = true;
  } else if (topType === 'token_usage_record') {
    if (isFiniteNum(payload.model_context_window) && payload.model_context_window > 0) {
      acc.effectiveContextWindow = Math.round(payload.model_context_window);
    }
    const usage = parseTokenUsageObj(payload.usage);
    if (usage !== null) recordRequestUsageSample(acc, usage, tsMs);
    const total = parseTokenUsageObj(payload.thread_token_usage);
    if (total !== null) acc.tokenTotals = total;
  } else if (topType === 'response_item') {
    applyResponseItem(acc, payload, tsMs);
  } else if (topType === 'event_msg') {
    applyEventMsg(acc, payload, tsMs);
  }
}
