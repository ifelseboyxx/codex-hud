import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../config.ts';
import {
  mergePolicyPair,
  normalizeApprovalPolicy,
  normalizeSandboxPolicy,
  resolvePermissionsInfo,
} from '../permissions.ts';
import { createEmptySessionState } from '../session-state.ts';
import { buildSnapshotViewModel } from '../view-model.ts';

void describe('domain/permissions: policy normalization and non-default permission modes', () => {
  void it('normalizes approval policies from MCP objects, rollout granular maps, SQLite JSON strings, and plain strings', () => {
    assert.equal(normalizeApprovalPolicy('never'), 'never');
    assert.equal(normalizeApprovalPolicy({ policy: 'on-request\x1b[31m', reviewer: 'user' }), 'on-request');
    assert.equal(normalizeApprovalPolicy({ granular: { sandbox_approval: false, rules: false } }), 'granular');
    assert.equal(normalizeApprovalPolicy('{"granular":{"sandbox_approval":false}}'), 'granular');
    assert.equal(normalizeApprovalPolicy(''), null);
    assert.equal(normalizeApprovalPolicy({}), null);
    assert.equal(normalizeApprovalPolicy(null), null);
  });

  void it('canonicalizes disabled and unrestricted sandbox variants across objects, JSON strings, and plain strings', () => {
    assert.equal(normalizeSandboxPolicy('disabled'), 'danger-full-access');
    assert.equal(normalizeSandboxPolicy('danger-full-access'), 'danger-full-access');
    assert.equal(normalizeSandboxPolicy('read-only'), 'read-only');
    assert.equal(normalizeSandboxPolicy({ type: 'disabled', display_name: 'Full Access' }), 'danger-full-access');
    assert.equal(normalizeSandboxPolicy({ type: 'disabled', display_name: 'Custom Profile' }), 'danger-full-access');
    assert.equal(normalizeSandboxPolicy('{"type":"disabled"}'), 'danger-full-access');
    assert.equal(normalizeSandboxPolicy({ type: 'danger-full-access' }), 'danger-full-access');
    assert.equal(
      normalizeSandboxPolicy({
        type: 'managed',
        display_name: 'Custom Unrestricted',
        file_system: { type: 'unrestricted' },
        network: 'enabled',
      }),
      'danger-full-access',
    );
  });

  void it('derives managed sandbox access from structural file_system entries', () => {
    assert.equal(
      normalizeSandboxPolicy(
        JSON.stringify({
          type: 'managed',
          display_name: 'Custom Read Only',
          file_system: {
            type: 'restricted',
            entries: [{ path: { type: 'special', value: { kind: 'root' } }, access: 'read' }],
          },
          network: 'restricted',
        }),
      ),
      'read-only',
    );
    assert.equal(
      normalizeSandboxPolicy(
        JSON.stringify({
          type: 'managed',
          file_system: { type: 'restricted', entries: [] },
          network: 'restricted',
        }),
      ),
      'read-only',
    );
    assert.equal(
      normalizeSandboxPolicy(
        JSON.stringify({
          type: 'managed',
          file_system: {
            type: 'restricted',
            entries: [
              { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
              { path: { type: 'path', path: '/ws' }, access: 'write' },
            ],
          },
          network: 'restricted',
        }),
      ),
      'workspace-write',
    );
  });

  void it('blocks spoofed Full Access labels on non-unrestricted profiles including escape, bidi, and newline obfuscation', () => {
    // Positive control: genuinely unrestricted payloads resolve to Full Access / danger-full-access.
    assert.equal(normalizeSandboxPolicy({ display_name: 'Full Access' }), 'Full Access');
    assert.equal(
      normalizeSandboxPolicy({
        type: 'managed',
        display_name: 'Full Access',
        file_system: { type: 'unrestricted' },
      }),
      'danger-full-access',
    );

    for (const spoofedLabel of [
      'Full Access',
      'Full Access\x1b[31m',
      'Full Access\x07',
      'Full\u200b Access',
      'Full\nAccess',
      'danger-full-access\x1b[0m',
    ]) {
      assert.equal(
        normalizeSandboxPolicy({
          type: 'managed',
          display_name: spoofedLabel,
          file_system: { type: 'restricted' },
          network: 'restricted',
        }),
        'managed',
        `restricted managed must block spoofed label ${JSON.stringify(spoofedLabel)}`,
      );
      assert.equal(
        normalizeSandboxPolicy({ type: 'managed', display_name: spoofedLabel }),
        'managed',
        `managed without file_system must block spoofed label ${JSON.stringify(spoofedLabel)}`,
      );
      assert.equal(
        normalizeSandboxPolicy({ type: 'external', display_name: spoofedLabel, network: 'restricted' }),
        'external-sandbox',
        `external sandbox must block spoofed label ${JSON.stringify(spoofedLabel)}`,
      );
      assert.equal(
        normalizeSandboxPolicy({ type: 'workspace-write', display_name: spoofedLabel }),
        'workspace-write',
        `workspace-write must ignore spoofed display_name ${JSON.stringify(spoofedLabel)}`,
      );
    }
  });

  void it('preserves sanitized non-unrestricted display names and external fallbacks', () => {
    assert.equal(
      normalizeSandboxPolicy({
        type: 'managed',
        display_name: 'Read Only',
        file_system: { type: 'restricted' },
        network: 'restricted',
      }),
      'Read Only',
    );
    assert.equal(
      normalizeSandboxPolicy({
        type: 'managed',
        display_name: 'Default\x07-workspace-permission-very-long-label',
        file_system: { type: 'restricted' },
        network: 'restricted',
      }),
      'Default-workspace-permi…',
    );
    assert.equal(normalizeSandboxPolicy({ type: 'external', network: 'restricted' }), 'external-sandbox');
    assert.equal(normalizeSandboxPolicy(null), null);
  });

  void it('merges policy pairs atomically without splicing partial primary and fallback policies', () => {
    const fallback = { approvalPolicy: 'never', sandboxPolicy: 'danger-full-access' };
    assert.deepEqual(mergePolicyPair({ approvalPolicy: null, sandboxPolicy: null }, fallback), fallback);
    assert.deepEqual(mergePolicyPair({ approvalPolicy: 'never', sandboxPolicy: null }, fallback), {
      approvalPolicy: 'never',
      sandboxPolicy: null,
    });
    assert.deepEqual(mergePolicyPair({ approvalPolicy: null, sandboxPolicy: 'workspace-write' }, fallback), {
      approvalPolicy: null,
      sandboxPolicy: 'workspace-write',
    });
  });

  void it('collapses empty post-sanitization policy labels to null in buildSnapshotViewModel', () => {
    const cfg = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const vm = buildSnapshotViewModel(
      {
        ...createEmptySessionState('mcp'),
        model: 'gpt-5.4',
        approvalPolicy: ' \x1b[31m ',
        sandboxPolicy: 'danger-full-access',
      },
      cfg,
      2000,
    );
    assert.equal(vm.model.approvalPolicy, null);
    assert.equal(vm.model.sandboxPolicy, 'danger-full-access');
    assert.deepEqual(vm.permissions, { mode: 'full-access', label: '⏵ Full Access', severity: 'warning' });
  });

  void it('classifies YOLO when approvals are never and sandbox is unrestricted', () => {
    const cfg = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const yoloVm = buildSnapshotViewModel(
      {
        ...createEmptySessionState('mcp'),
        model: 'gpt-5.4',
        approvalPolicy: 'never',
        sandboxPolicy: 'danger-full-access',
      },
      cfg,
      2000,
    );
    assert.deepEqual(yoloVm.permissions, { mode: 'yolo', label: '⏵⏵ YOLO', severity: 'danger' });
    assert.deepEqual(resolvePermissionsInfo('never', 'disabled'), {
      mode: 'yolo',
      label: '⏵⏵ YOLO',
      severity: 'danger',
    });
    assert.deepEqual(resolvePermissionsInfo('never', 'Full Access'), {
      mode: 'yolo',
      label: '⏵⏵ YOLO',
      severity: 'danger',
    });
  });

  void it('classifies Full Access, Auto-approve, and Read Only with read-only overriding never approval', () => {
    assert.deepEqual(resolvePermissionsInfo('on-request', 'danger-full-access'), {
      mode: 'full-access',
      label: '⏵ Full Access',
      severity: 'warning',
    });
    assert.deepEqual(resolvePermissionsInfo(null, 'Full Access'), {
      mode: 'full-access',
      label: '⏵ Full Access',
      severity: 'warning',
    });
    assert.deepEqual(resolvePermissionsInfo('never', 'workspace-write'), {
      mode: 'auto-approve',
      label: '⏵ Auto-approve',
      severity: 'warning',
    });
    assert.deepEqual(resolvePermissionsInfo('never', null), {
      mode: 'auto-approve',
      label: '⏵ Auto-approve',
      severity: 'warning',
    });
    assert.deepEqual(resolvePermissionsInfo('on-request', 'Read Only with network access'), {
      mode: 'read-only',
      label: 'Read Only',
      severity: 'info',
    });
    assert.deepEqual(resolvePermissionsInfo('never', 'read-only'), {
      mode: 'read-only',
      label: 'Read Only',
      severity: 'info',
    });
  });

  void it('suppresses default safe approval and restricted sandbox combinations', () => {
    assert.equal(resolvePermissionsInfo('on-request', 'workspace-write'), null);
    assert.equal(resolvePermissionsInfo('on-request', 'Default'), null);
    assert.equal(resolvePermissionsInfo('on-request', 'managed'), null);
    assert.equal(resolvePermissionsInfo('untrusted', 'workspace-write'), null);
    assert.equal(resolvePermissionsInfo('granular', 'workspace-write'), null);
    assert.equal(resolvePermissionsInfo(null, null), null);
  });
});
