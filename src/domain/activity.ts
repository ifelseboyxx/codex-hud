import type { ActivityItemStatus, RawAgentEvent, RawMcpEvent, RawSkillEvent, RawToolEvent } from './session-state.ts';
import { sanitizeTerminalLabel, truncatePlainChars } from './text.ts';

export interface NormalizedToolItem {
  readonly id: string;
  readonly name: string;
  readonly target: string | null;
  readonly status: ActivityItemStatus;
  readonly count: number;
  readonly durationMs: number | null;
  readonly lastAtMs: number;
}

export interface NormalizedSkillItem {
  readonly name: string;
  readonly source: 'explicit' | 'implicit' | 'loaded';
  readonly invokedCount: number;
  readonly lastUsedAtMs: number;
}

export interface NormalizedMcpItem {
  readonly server: string;
  readonly tool: string | null;
  readonly status: ActivityItemStatus | 'mounted';
  readonly callCount: number;
  readonly failCount: number;
  readonly durationMs: number | null;
  readonly lastAtMs: number;
}

export interface NormalizedAgentItem {
  readonly threadId: string;
  readonly name: string;
  readonly role: string | null;
  readonly model: string | null;
  readonly reasoningEffort: string | null;
  readonly status: ActivityItemStatus;
  readonly updatedAtMs: number;
}

export interface ToolFrequencySummary {
  readonly name: string;
  readonly totalCount: number;
  readonly runningCount: number;
  readonly failedCount: number;
  readonly lastAtMs: number;
}

export interface ActivitySummary {
  readonly toolsRunning: number;
  readonly toolsCompleted: number;
  readonly toolsFailed: number;
  readonly skillsInvoked: number;
  readonly skillsLoaded: number;
  readonly mcpsRunning: number;
  readonly mcpsInvoked: number;
  readonly mcpsMounted: number;
  readonly mcpsFailed: number;
  readonly agentsRunning: number;
  readonly agentsFailed: number;
  readonly agentsTotal: number;
}

export interface AggregatedActivity {
  readonly summary: ActivitySummary;
  readonly tools: readonly NormalizedToolItem[];
  readonly toolFrequencies: readonly ToolFrequencySummary[];
  readonly skills: readonly NormalizedSkillItem[];
  readonly mcps: readonly NormalizedMcpItem[];
  readonly agents: readonly NormalizedAgentItem[];
}

function statusPriority(status: ActivityItemStatus | 'mounted'): number {
  if (status === 'running') return 0;
  if (status === 'failed') return 1;
  if (status === 'interrupted') return 2;
  if (status === 'completed') return 3;
  return 4;
}

function aggregateTools(rawTools: readonly RawToolEvent[]): {
  readonly items: readonly NormalizedToolItem[];
  readonly frequencies: readonly ToolFrequencySummary[];
  readonly running: number;
  readonly completed: number;
  readonly failed: number;
} {
  let running = 0;
  let completed = 0;
  let failed = 0;
  const byKey = new Map<string, NormalizedToolItem>();
  const byName = new Map<string, ToolFrequencySummary>();

  for (const item of rawTools) {
    const name = truncatePlainChars(item.name, 40);
    if (name.length === 0) continue;
    const target = item.target !== null ? truncatePlainChars(item.target, 60) : null;
    const cleanTarget = target !== null && target.length > 0 ? target : null;
    const lastAtMs = item.completedAtMs ?? item.startedAtMs ?? 0;

    if (item.status === 'running') running += 1;
    else if (item.status === 'failed') failed += 1;
    else completed += 1;

    const prevFreq = byName.get(name);
    byName.set(name, {
      name,
      totalCount: (prevFreq?.totalCount ?? 0) + 1,
      runningCount: (prevFreq?.runningCount ?? 0) + (item.status === 'running' ? 1 : 0),
      failedCount: (prevFreq?.failedCount ?? 0) + (item.status === 'failed' ? 1 : 0),
      lastAtMs: Math.max(prevFreq?.lastAtMs ?? 0, lastAtMs),
    });

    const key = item.status === 'running' ? `run:${item.id}` : `done:${name}:${cleanTarget ?? ''}:${item.status}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, {
        id: item.id,
        name,
        target: cleanTarget,
        status: item.status,
        count: 1,
        durationMs: item.durationMs,
        lastAtMs,
      });
    } else {
      byKey.set(key, {
        ...prev,
        count: prev.count + 1,
        durationMs: item.durationMs ?? prev.durationMs,
        lastAtMs: Math.max(prev.lastAtMs, lastAtMs),
      });
    }
  }

  const items = [...byKey.values()].sort((a, b) => {
    const pDiff = statusPriority(a.status) - statusPriority(b.status);
    if (pDiff !== 0) return pDiff;
    if (b.lastAtMs !== a.lastAtMs) return b.lastAtMs - a.lastAtMs;
    return a.name.localeCompare(b.name);
  });
  const frequencies = [...byName.values()].sort((a, b) => {
    const runDiff = (a.runningCount > 0 ? 0 : 1) - (b.runningCount > 0 ? 0 : 1);
    if (runDiff !== 0) return runDiff;
    const failDiff = (a.failedCount > 0 ? 0 : 1) - (b.failedCount > 0 ? 0 : 1);
    if (failDiff !== 0) return failDiff;
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    if (b.lastAtMs !== a.lastAtMs) return b.lastAtMs - a.lastAtMs;
    return a.name.localeCompare(b.name);
  });
  return { items, frequencies, running, completed, failed };
}

function aggregateSkills(
  rawSkills: readonly RawSkillEvent[],
  loadedSkills: readonly string[],
): {
  readonly items: readonly NormalizedSkillItem[];
  readonly invoked: number;
  readonly loaded: number;
} {
  const byName = new Map<string, NormalizedSkillItem>();

  for (const rawName of loadedSkills) {
    const name = truncatePlainChars(rawName, 48);
    if (name.length === 0) continue;
    if (!byName.has(name)) {
      byName.set(name, { name, source: 'loaded', invokedCount: 0, lastUsedAtMs: 0 });
    }
  }

  for (const ev of rawSkills) {
    const name = truncatePlainChars(ev.name, 48);
    if (name.length === 0) continue;
    const prev = byName.get(name);
    const nextSource =
      ev.source === 'explicit' || prev?.source === 'explicit'
        ? 'explicit'
        : ev.source === 'implicit' || prev?.source === 'implicit'
          ? 'implicit'
          : 'loaded';
    byName.set(name, {
      name,
      source: nextSource,
      invokedCount: (prev?.invokedCount ?? 0) + Math.max(0, ev.invokedCount),
      lastUsedAtMs: Math.max(prev?.lastUsedAtMs ?? 0, ev.lastUsedAtMs ?? 0),
    });
  }

  const items = [...byName.values()].sort((a, b) => {
    const aActive = a.invokedCount > 0 ? 0 : 1;
    const bActive = b.invokedCount > 0 ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    if (b.invokedCount !== a.invokedCount) return b.invokedCount - a.invokedCount;
    if (a.source !== b.source) {
      const rank = (s: NormalizedSkillItem['source']): number => (s === 'explicit' ? 0 : s === 'implicit' ? 1 : 2);
      return rank(a.source) - rank(b.source);
    }
    if (b.lastUsedAtMs !== a.lastUsedAtMs) return b.lastUsedAtMs - a.lastUsedAtMs;
    return a.name.localeCompare(b.name);
  });

  const invoked = items.filter((i) => i.invokedCount > 0).length;
  return { items, invoked, loaded: items.length };
}

const BUILTIN_CODEX_MCP_SERVERS: ReadonlySet<string> = new Set([
  'codex_apps',
  'codex_tui',
  'codex_hud',
  'node_repl',
  'cua_repl',
]);

function isBuiltinCodexMcp(server: string): boolean {
  return BUILTIN_CODEX_MCP_SERVERS.has(server.toLowerCase().replaceAll('-', '_'));
}

function aggregateMcps(
  rawMcps: readonly RawMcpEvent[],
  loadedServers: readonly string[],
): {
  readonly items: readonly NormalizedMcpItem[];
  readonly running: number;
  readonly invoked: number;
  readonly mounted: number;
  readonly failed: number;
} {
  let running = 0;
  let failed = 0;
  const byServer = new Map<string, NormalizedMcpItem>();

  for (const rawServer of loadedServers) {
    const server = truncatePlainChars(rawServer, 40);
    if (server.length === 0 || isBuiltinCodexMcp(server)) continue;
    if (!byServer.has(server)) {
      byServer.set(server, {
        server,
        tool: null,
        status: 'mounted',
        callCount: 0,
        failCount: 0,
        durationMs: null,
        lastAtMs: 0,
      });
    }
  }

  for (const ev of rawMcps) {
    const server = truncatePlainChars(ev.server, 40);
    const tool = truncatePlainChars(ev.tool, 40);
    if (server.length === 0 || isBuiltinCodexMcp(server)) continue;
    if (ev.status === 'running') running += 1;
    if (ev.status === 'failed') failed += 1;

    const lastAtMs = ev.completedAtMs ?? ev.startedAtMs ?? 0;
    const prev = byServer.get(server);
    const nextStatus =
      ev.status === 'running' || prev?.status === 'running' ? 'running' : ev.status === 'failed' ? 'failed' : ev.status;
    byServer.set(server, {
      server,
      tool: tool.length > 0 ? tool : (prev?.tool ?? null),
      status: nextStatus,
      callCount: (prev?.callCount ?? 0) + 1,
      failCount: (prev?.failCount ?? 0) + (ev.status === 'failed' ? 1 : 0),
      durationMs: ev.durationMs ?? prev?.durationMs ?? null,
      lastAtMs: Math.max(prev?.lastAtMs ?? 0, lastAtMs),
    });
  }

  const items = [...byServer.values()].sort((a, b) => {
    const pDiff = statusPriority(a.status) - statusPriority(b.status);
    if (pDiff !== 0) return pDiff;
    if (b.callCount !== a.callCount) return b.callCount - a.callCount;
    if (b.lastAtMs !== a.lastAtMs) return b.lastAtMs - a.lastAtMs;
    return a.server.localeCompare(b.server);
  });
  const invoked = items.filter((item) => item.callCount > 0).length;
  return { items, running, invoked, mounted: items.length, failed };
}

function aggregateAgents(rawAgents: readonly RawAgentEvent[]): {
  readonly items: readonly NormalizedAgentItem[];
  readonly running: number;
  readonly failed: number;
  readonly total: number;
} {
  const byThread = new Map<string, NormalizedAgentItem>();
  for (const ev of rawAgents) {
    const threadId = sanitizeTerminalLabel(ev.threadId);
    const name = truncatePlainChars(ev.name, 40);
    if (threadId.length === 0 && name.length === 0) continue;
    const key = threadId.length > 0 ? threadId : name;
    const updatedAtMs = ev.updatedAtMs ?? 0;
    const prev = byThread.get(key);
    if (!prev || updatedAtMs >= prev.updatedAtMs) {
      byThread.set(key, {
        threadId: key,
        name: name.length > 0 ? name : key.slice(0, 12),
        role: ev.role !== null ? truncatePlainChars(ev.role, 24) : (prev?.role ?? null),
        model: ev.model !== null ? truncatePlainChars(ev.model, 32) : (prev?.model ?? null),
        reasoningEffort:
          ev.reasoningEffort !== null ? truncatePlainChars(ev.reasoningEffort, 16) : (prev?.reasoningEffort ?? null),
        status: ev.status,
        updatedAtMs,
      });
    }
  }

  const items = [...byThread.values()].sort((a, b) => {
    const pDiff = statusPriority(a.status) - statusPriority(b.status);
    if (pDiff !== 0) return pDiff;
    if (b.updatedAtMs !== a.updatedAtMs) return b.updatedAtMs - a.updatedAtMs;
    return a.name.localeCompare(b.name);
  });
  const running = items.filter((i) => i.status === 'running').length;
  const failed = items.filter((i) => i.status === 'failed').length;
  return { items, running, failed, total: items.length };
}

export function aggregateSessionActivity(input: {
  readonly tools: readonly RawToolEvent[];
  readonly skills: readonly RawSkillEvent[];
  readonly mcps: readonly RawMcpEvent[];
  readonly agents: readonly RawAgentEvent[];
  readonly loadedMcpServers: readonly string[];
  readonly loadedSkills: readonly string[];
}): AggregatedActivity {
  const tools = aggregateTools(input.tools);
  const skills = aggregateSkills(input.skills, input.loadedSkills);
  const mcps = aggregateMcps(input.mcps, input.loadedMcpServers);
  const agents = aggregateAgents(input.agents);
  return {
    summary: {
      toolsRunning: tools.running,
      toolsCompleted: tools.completed,
      toolsFailed: tools.failed,
      skillsInvoked: skills.invoked,
      skillsLoaded: skills.loaded,
      mcpsRunning: mcps.running,
      mcpsInvoked: mcps.invoked,
      mcpsMounted: mcps.mounted,
      mcpsFailed: mcps.failed,
      agentsRunning: agents.running,
      agentsFailed: agents.failed,
      agentsTotal: agents.total,
    },
    tools: tools.items,
    toolFrequencies: tools.frequencies,
    skills: skills.items,
    mcps: mcps.items,
    agents: agents.items,
  };
}
