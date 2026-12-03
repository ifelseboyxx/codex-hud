/* @host-contract
 * Native Codex CLI MCP Statusline Provider (docs/host-contracts.md §1):
 * - Implements initialize (2025-06-18), ping, tools/list, tools/call, resources/list,
 *   resources/templates/list, and resources/read.
 * - resources/read executes zero synchronous disk/SQLite/Git I/O (<20ms in-memory lookup)
 *   and degrades to a valid fallback UiTree instead of returning a JSON-RPC error (#62629).
 */
import { readHudConfigLenient } from '../collectors/config-store.ts';
import { createDefaultHudConfig, resolveEffectiveConfig } from '../domain/config.ts';
import { CODEX_HUD_VERSION, isPlainObject } from '../domain/guards.ts';
import type { HudConfig } from '../domain/schema.ts';
import type { SessionState } from '../domain/session-state.ts';
import { truncatePlainChars } from '../domain/text.ts';
import { buildSnapshotViewModel } from '../domain/view-model.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import {
  createFallbackUiTree,
  renderMcpUiTree,
  renderPlainStatuslineSummary,
  type UiTreeNode,
} from '../render/surfaces/mcp-uitree.ts';
import { createMcpEnrichedAdapter, type McpEnrichedTelemetryAdapter } from './enriched-adapter.ts';
import { decodeStatuslineState } from './state-codec.ts';
import { startStdioRpcServer, type StdioRpcServerHandle } from './stdio-rpc.ts';

export const MCP_PROTOCOL_VERSION: string = '2025-06-18';
export const STATUSLINE_TOOL_NAME: string = 'codex_hud_statusline';
export const STATUSLINE_RESOURCE_URI: string = 'ui://codex-hud/footer';
const ENRICHMENT_REFRESH_INTERVAL_MS = 1500;
const CONFIG_REFRESH_INTERVAL_MS = 5000;
const MAX_FIRST_SEEN_THREADS = 64;
const SIGNAL_EXIT_GRACE_MS = 250;

/** Binds SIGINT/SIGTERM to graceful server shutdown, with an unreffed guard for stalled stdout pipes. */
export function awaitMcpServerWithSignals(server: StdioRpcServerHandle): Promise<void> {
  const onSig = (): void => {
    server.close();
    const forceExit = setTimeout(() => {
      process.exit(0);
    }, SIGNAL_EXIT_GRACE_MS);
    if (typeof forceExit.unref === 'function') forceExit.unref();
  };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  return server.closed.finally(() => {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
  });
}

export interface McpStatuslineServerOptions {
  readonly adapter?: McpEnrichedTelemetryAdapter;
  readonly enrichmentIntervalMs?: number;
  readonly version?: string;
}

export interface McpStatuslineServerHandle extends StdioRpcServerHandle {
  readonly handleRpcMethod: (method: string, params: Record<string, unknown>) => unknown;
}

export function createMcpStatuslineServer(
  ctx: RuntimeContext,
  options: McpStatuslineServerOptions = {},
): McpStatuslineServerHandle {
  const adapter = options.adapter ?? createMcpEnrichedAdapter();
  const refreshIntervalMs = Math.max(200, options.enrichmentIntervalMs ?? ENRICHMENT_REFRESH_INTERVAL_MS);
  const serverVersion = options.version ?? CODEX_HUD_VERSION;

  let cachedConfig: HudConfig = createDefaultHudConfig('full');
  let lastConfigLoadMs = 0;
  let lastMergedState: SessionState | null = null;
  let pendingTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshInFlight = false;
  let isClosed = false;
  const shutdownController = new AbortController();
  const firstSeenByThread = new Map<string, number>();

  const rememberThreadFirstSeen = (rawKey: string, nowMs: number): number => {
    const key = truncatePlainChars(rawKey, 256);
    const existing = firstSeenByThread.get(key);
    if (existing !== undefined) return existing;
    if (firstSeenByThread.size >= MAX_FIRST_SEEN_THREADS) {
      const oldest = firstSeenByThread.keys().next().value;
      if (oldest !== undefined) firstSeenByThread.delete(oldest);
    }
    firstSeenByThread.set(key, nowMs);
    return nowMs;
  };

  const scheduleBackgroundRefresh = (state: SessionState): void => {
    if (isClosed) return;
    const key = state.threadId ?? state.cwd ?? '__default__';
    const now = ctx.nowMs();
    const lastRun = adapter.getLastRefreshMs(key);
    if (now - lastRun < refreshIntervalMs || pendingTimer !== null || refreshInFlight) return;
    adapter.markRefreshAttempt(key, now);

    pendingTimer = setTimeout(() => {
      pendingTimer = null;
      if (isClosed) return;
      refreshInFlight = true;
      void (async () => {
        try {
          if (ctx.nowMs() - lastConfigLoadMs >= CONFIG_REFRESH_INTERVAL_MS) {
            cachedConfig = readHudConfigLenient(ctx, { defaultPreset: 'full' }).config;
            lastConfigLoadMs = ctx.nowMs();
          }
          const eff = resolveEffectiveConfig(cachedConfig, { detectedColorMode: 'none' });
          await adapter.refreshEnrichmentAsync(ctx, key, {
            explicitThreadId: state.threadId ?? undefined,
            targetCwd: state.cwd ?? undefined,
            requiredCollectors: eff.requiredCollectors,
            includeSqliteFallback: false,
            signal: shutdownController.signal,
          });
        } catch {
          // Background enrichment errors never disrupt statusline reads.
        } finally {
          refreshInFlight = false;
        }
      })();
    }, 0);
    if (typeof pendingTimer.unref === 'function') pendingTimer.unref();
  };

  const renderUiTreePayload = (params: Record<string, unknown>): UiTreeNode | null => {
    try {
      const nowMs = ctx.nowMs();
      const rawMeta = isPlainObject(params._meta) ? params._meta : null;
      const hostState = decodeStatuslineState(rawMeta, nowMs);
      if (hostState === null) {
        adapter.setHostState(null);
        lastMergedState = null;
        return null;
      }
      adapter.setHostState(hostState);
      scheduleBackgroundRefresh(hostState);
      const rawMerged = adapter.getMergedInMemory(hostState);
      if (rawMerged === null) {
        lastMergedState = null;
        return null;
      }
      const threadKey = rawMerged.threadId ?? rawMerged.cwd;
      const merged =
        rawMerged.sessionStartedAtMs === null && threadKey !== null
          ? { ...rawMerged, sessionStartedAtMs: rememberThreadFirstSeen(threadKey, nowMs) }
          : rawMerged;
      lastMergedState = merged;
      const eff = resolveEffectiveConfig(cachedConfig, { detectedColorMode: 'none' });
      const vm = buildSnapshotViewModel(merged, eff, nowMs);
      return renderMcpUiTree(vm);
    } catch {
      return createFallbackUiTree('codex-hud');
    }
  };

  const renderPlainToolSummary = (): string => {
    try {
      if (lastMergedState === null) return 'codex-hud: waiting for active session statusline state.';
      const eff = resolveEffectiveConfig(cachedConfig, { detectedColorMode: 'none' });
      const vm = buildSnapshotViewModel(lastMergedState, eff, ctx.nowMs());
      const text = renderPlainStatuslineSummary(vm);
      return text.length > 0 ? text : 'codex-hud: active session idle.';
    } catch {
      return 'codex-hud: status summary unavailable.';
    }
  };

  const handleRpcMethod = (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: {
            name: 'codex-hud',
            version: serverVersion,
          },
        };
      case 'ping':
        return {};
      case 'tools/list':
        return {
          tools: [
            {
              name: STATUSLINE_TOOL_NAME,
              title: 'Codex HUD',
              description: 'Read-only telemetry statusline summary for Codex CLI.',
              inputSchema: {
                type: 'object',
                properties: {},
                additionalProperties: false,
              },
              annotations: {
                readOnlyHint: true,
                openWorldHint: false,
              },
              _meta: {
                'openai/ui': {
                  entrypoints: [
                    {
                      type: 'statusline',
                      resourceUri: STATUSLINE_RESOURCE_URI,
                    },
                  ],
                },
              },
            },
          ],
        };
      case 'tools/call':
        return {
          content: [{ type: 'text', text: renderPlainToolSummary() }],
          isError: false,
        };
      case 'resources/list':
        return {
          resources: [
            {
              uri: STATUSLINE_RESOURCE_URI,
              name: 'Codex HUD Footer',
              description: 'Live Codex HUD statusline UiTree payload.',
              mimeType: 'application/json',
            },
          ],
        };
      case 'resources/templates/list':
        return { resourceTemplates: [] };
      case 'resources/read': {
        const uri = typeof params.uri === 'string' ? params.uri : STATUSLINE_RESOURCE_URI;
        const tree = uri === STATUSLINE_RESOURCE_URI ? renderUiTreePayload(params) : createFallbackUiTree('codex-hud');
        return {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(tree),
            },
          ],
        };
      }
      default:
        return { __rpcError: { code: -32601, message: `Method not found: ${method}` } };
    }
  };

  const rpc = startStdioRpcServer({
    stdin: ctx.stdin,
    stdout: ctx.stdout,
    handleRequest: (method, params) => handleRpcMethod(method, params),
    onClose: () => {
      isClosed = true;
      shutdownController.abort();
      if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
      }
    },
  });

  return {
    close: rpc.close,
    closed: rpc.closed,
    handleRpcMethod,
  };
}
