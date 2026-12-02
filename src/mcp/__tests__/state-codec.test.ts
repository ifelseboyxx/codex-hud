import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { decodeStatuslineState, STATUSLINE_META_KEY } from '../state-codec.ts';

void describe('mcp/state-codec: Codex StatuslineState decoding', () => {
  void it('decodes object-shaped approval and permissions metadata and sanitizes policy labels', () => {
    const decoded = decodeStatuslineState(
      {
        [STATUSLINE_META_KEY]: {
          app: { cli_version: '0.172.0', display_mode: 'standard' },
          account: { rate_limits: [] },
          thread: {
            id: 'thread-obj-fields',
            name: null,
            agent: { state: 'ready' },
            model: { display_name: 'gpt-5.4', provider: 'openai', reasoning_level: 'medium', service_tier: 'normal' },
            workspace: { cwd: '/tmp/ws' },
            usage: { context: {} },
            approval: { policy: 'on-request\x1b[31m', reviewer: 'user' },
            permissions: {
              display_name: 'Default\x07-workspace-permission-very-long-label',
              type: 'managed',
              file_system: { type: 'restricted' },
              network: 'restricted',
            },
          },
        },
      },
      1_700_000_000_000,
    );
    assert.ok(decoded !== null);
    assert.equal(decoded.approvalPolicy, 'on-request');
    assert.ok(decoded.sandboxPolicy !== null && decoded.sandboxPolicy.length <= 24);
    assert.equal(decoded.sandboxPolicy.includes('\x07'), false);
  });

  void it('decodes disabled permissions as danger-full-access regardless of display_name and accepts policy-only frames', () => {
    const yoloDecoded = decodeStatuslineState(
      {
        [STATUSLINE_META_KEY]: {
          app: { cli_version: '0.172.0', display_mode: 'standard' },
          account: { rate_limits: [] },
          thread: {
            agent: { state: 'ready' },
            model: {},
            workspace: {},
            usage: { context: {} },
            approval: { policy: 'never', reviewer: 'user' },
            permissions: { display_name: 'Localized Custom Name', type: 'disabled' },
          },
        },
      },
      1_700_000_000_000,
    );
    assert.ok(yoloDecoded !== null);
    assert.equal(yoloDecoded.approvalPolicy, 'never');
    assert.equal(yoloDecoded.sandboxPolicy, 'danger-full-access');
  });
});
