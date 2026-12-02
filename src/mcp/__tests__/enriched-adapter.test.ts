import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createEmptySessionState } from '../../domain/session-state.ts';
import { createRuntimeContext } from '../../platform/runtime-context.ts';
import { createMcpEnrichedAdapter } from '../enriched-adapter.ts';

void describe('mcp/enriched-adapter: atomic policy merge between live MCP and enrichment', () => {
  void it('falls back to enrichment policies when MCP omits both and refuses to splice partial live policies', () => {
    const adapter = createMcpEnrichedAdapter({
      id: 'stub',
      collect() {
        return {
          ...createEmptySessionState('passive'),
          threadId: 'thread-fallback',
          cwd: '/tmp/ws',
          approvalPolicy: 'never',
          sandboxPolicy: 'danger-full-access',
        };
      },
    });
    const ctx = createRuntimeContext({ cwd: '/tmp/ws', nowMs: () => 1_700_000_000_000 });
    adapter.refreshEnrichmentNow(ctx, 'thread-fallback');

    // Positive control: MCP frame with neither policy inherits enrichment pair atomically.
    const hostWithoutPolicies = {
      ...createEmptySessionState('mcp'),
      threadId: 'thread-fallback',
      cwd: '/tmp/ws',
      model: 'gpt-5.4',
    };
    const mergedFallback = adapter.getMergedInMemory(hostWithoutPolicies);
    assert.equal(mergedFallback?.approvalPolicy, 'never');
    assert.equal(mergedFallback?.sandboxPolicy, 'danger-full-access');

    // Partial live MCP policy must not splice with stale rollout danger-full-access into a false YOLO.
    const hostPartialPolicy = {
      ...hostWithoutPolicies,
      approvalPolicy: 'never',
      sandboxPolicy: null,
    };
    const mergedPartial = adapter.getMergedInMemory(hostPartialPolicy);
    assert.equal(mergedPartial?.approvalPolicy, 'never');
    assert.equal(mergedPartial?.sandboxPolicy, null);
  });
});
