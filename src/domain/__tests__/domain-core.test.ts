import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { aggregateSessionActivity } from '../activity.ts';
import { applyConfigSetAssignment, createDefaultHudConfig, parseHudConfig, resolveEffectiveConfig } from '../config.ts';
import { isSemverAtLeast } from '../guards.ts';
import { formatHookCommand, isOwnedHookCommand, unwrapHookCommandScriptPath } from '../hook-ownership.ts';
import { isAllowedCodexRelativePath } from '../path-policy.ts';
import { resolveQuotaState } from '../quota.ts';
import { createEmptySessionState } from '../session-state.ts';
import { computeDecodeTokensPerSec, resolveCacheTelemetry } from '../telemetry.ts';
import { escapeTmuxText, sanitizeTerminalText } from '../text.ts';
import { buildSnapshotViewModel } from '../view-model.ts';

void describe('domain core algorithms', () => {
  void it('enforces Codex Home allowlist and hard denylist', () => {
    assert.equal(isAllowedCodexRelativePath('sessions/2026/11/28/rollout-2026-11-28T10-00-00-abc.jsonl'), true);
    assert.equal(isAllowedCodexRelativePath('state_5.sqlite'), true);
    assert.equal(isAllowedCodexRelativePath('hooks.json'), false);
    assert.equal(isAllowedCodexRelativePath('hooks.json', { allowHooksJson: true }), true);
    assert.equal(isAllowedCodexRelativePath('auth.json'), false);
    assert.equal(isAllowedCodexRelativePath('config.toml'), false);
    assert.equal(isAllowedCodexRelativePath('shell_snapshots/abc.sh'), false);
    assert.equal(isAllowedCodexRelativePath('thread_history_1.sqlite'), false);
    assert.equal(isAllowedCodexRelativePath('sessions/../auth.json'), false);
  });

  void it('strips 7/8-bit ANSI/OSC/bidi sequences and escapes tmux hashes', () => {
    assert.equal(sanitizeTerminalText('main\x1b]52;c;evil\x07\u202e\x9b31m-ok'), 'main-ok');
    assert.equal(escapeTmuxText('feat/#(touch /tmp/pwn) #[bg=red]'), 'feat/##(touch /tmp/pwn) ##[bg=red]');
  });

  void it('validates semver thresholds conservatively for prereleases', () => {
    assert.equal(isSemverAtLeast('0.174.0', 0, 174, 0), true);
    assert.equal(isSemverAtLeast('0.174.0-alpha.9', 0, 174, 0), false);
    assert.equal(isSemverAtLeast('0.172.0', 0, 174, 0), false);
    assert.equal(isSemverAtLeast('0.172.0', 0, 171, 0), true);
  });

  void it('formats, unwraps, and verifies hook command ownership safely', () => {
    const cleanPosix = formatHookCommand('/Users/alice/my dir/cli.mjs', 'darwin');
    assert.equal(cleanPosix, "node '/Users/alice/my dir/cli.mjs' hook-ingest");
    assert.equal(unwrapHookCommandScriptPath(cleanPosix, '/Users/alice', 'darwin'), '/Users/alice/my dir/cli.mjs');
    assert.equal(
      isOwnedHookCommand(cleanPosix, '/Users/alice/my dir/cli.mjs', { homeDir: '/Users/alice', platform: 'darwin' }),
      true,
    );
    assert.equal(
      isOwnedHookCommand('node /Users/alice/other/cli.mjs hook-ingest', '/Users/alice/my dir/cli.mjs', {
        homeDir: '/Users/alice',
        platform: 'darwin',
      }),
      false,
    );
    assert.throws(() => formatHookCommand('C:\\bad%COMSPEC%\\cli.mjs', 'win32'));
    assert.throws(() => formatHookCommand('/tmp/bad\ncli.mjs', 'linux'));
    assert.equal(unwrapHookCommandScriptPath('node /tmp/a.mjs hook-ingest; id', '/home/a', 'linux'), null);
  });

  void it('parses config, applies --set assignments, and resolves narrow collectors', () => {
    const parsed = parseHudConfig({ v: 1, preset: 'supplement', costCurrency: 'cny' });
    assert.equal(parsed.warnings.length, 0);
    assert.equal(parsed.config.preset, 'supplement');
    assert.equal(parsed.config.costCurrency, 'cny');

    const updated = applyConfigSetAssignment('maxItemsPerLine', '6', createDefaultHudConfig('full'));
    assert.equal(updated.ok, true);
    if (updated.ok) assert.equal(updated.config.maxItemsPerLine, 6);

    const eff = resolveEffectiveConfig(createDefaultHudConfig('zen'), {
      termWidth: 60,
      detectedColorMode: 'truecolor',
    });
    assert.equal(eff.isNarrow, true);
    assert.equal(eff.resolvedColorMode, 'truecolor');
    assert.equal(eff.requiredCollectors.has('git'), false);
    assert.equal(eff.requiredCollectors.has('hooks'), false);

    const minimalEff = resolveEffectiveConfig(createDefaultHudConfig('minimal'));
    assert.equal(minimalEff.requiredCollectors.has('git'), false);
    assert.equal(minimalEff.requiredCollectors.has('hooks'), true);
  });

  void it('formats quota reset labels at exact local minute without rounding across midnight', () => {
    const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
    const exactMidnightEdgeSec = Date.parse('2026-11-28T23:59:45.000Z') / 1000;
    const nextDayEarlySec = Date.parse('2026-11-29T00:00:29.000Z') / 1000;
    const resolved = resolveQuotaState(
      {
        limitId: 'codex',
        primary: { usedPercent: 60, windowMinutes: 300, resetsAtSec: exactMidnightEdgeSec },
        secondary: { usedPercent: 40, windowMinutes: 10_080, resetsAtSec: nextDayEarlySec },
        observedAtMs: nowMs - 5000,
        isCrossSessionFallback: false,
      },
      nowMs,
      1800,
    );
    assert.ok(resolved !== null);
    assert.equal(resolved.windows[0]?.remainingPercent, 40);
    assert.equal(resolved.windows[0]?.resetLabel, '23:59');
    assert.equal(resolved.windows[0]?.windowExpired, false);
    assert.equal(resolved.windows[1]?.resetLabel, '11-29 00:00');
  });

  void it('formats quota reset labels across positive offsets and DST transitions', () => {
    const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
    const nowSec = nowMs / 1000;
    const resolvedCst = resolveQuotaState(
      {
        limitId: 'codex',
        primary: { usedPercent: 20, windowMinutes: 300, resetsAtSec: nowSec + 11_700 },
        secondary: { usedPercent: 50, windowMinutes: 10_080, resetsAtSec: nowSec + 312_000 },
        observedAtMs: nowMs - 1000,
        isCrossSessionFallback: false,
      },
      nowMs,
      1800,
      () => 480,
    );
    assert.equal(resolvedCst?.windows[0]?.resetLabel, '23:15');
    assert.equal(resolvedCst?.windows[1]?.resetLabel, '12-02 10:40');

    const dstNowMs = Date.parse('2026-11-01T01:30:00.000Z');
    const dstResetSec = Date.parse('2026-11-01T07:30:00.000Z') / 1000;
    const resolvedDst = resolveQuotaState(
      {
        limitId: 'codex',
        primary: { usedPercent: 10, windowMinutes: 300, resetsAtSec: dstResetSec },
        secondary: null,
        observedAtMs: dstNowMs,
        isCrossSessionFallback: false,
      },
      dstNowMs,
      1800,
      (atMs) => (atMs < Date.parse('2026-11-01T06:00:00.000Z') ? -240 : -300),
    );
    assert.equal(resolvedDst?.windows[0]?.resetLabel, '11-01 02:30');
  });

  void it('marks expired quota windows and omits reset label when resetsAtSec is missing or out of bounds', () => {
    const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
    const nowSec = nowMs / 1000;
    const resolved = resolveQuotaState(
      {
        limitId: 'codex',
        primary: { usedPercent: 40, windowMinutes: 300, resetsAtSec: nowSec - 60 },
        secondary: { usedPercent: 10, windowMinutes: 10_080, resetsAtSec: null },
        observedAtMs: nowMs,
        isCrossSessionFallback: false,
      },
      nowMs,
      1800,
    );
    assert.equal(resolved?.windows[0]?.windowExpired, true);
    assert.equal(resolved?.windows[0]?.resetLabel, null);
    assert.equal(resolved?.windows[1]?.windowExpired, false);
    assert.equal(resolved?.windows[1]?.resetLabel, null);
  });

  void it('detects single-request cache anomalies while suppressing compaction and cumulative fallback', () => {
    const anomaly = resolveCacheTelemetry(
      {
        inputTokens: 50_000,
        cachedInputTokens: 10_000,
        timestampMs: 20_000,
        model: 'gpt-6.2',
        compactedSincePrev: false,
      },
      {
        inputTokens: 50_000,
        cachedInputTokens: 45_000,
        timestampMs: 10_000,
        model: 'gpt-6.2',
        compactedSincePrev: false,
      },
      null,
    );
    assert.equal(anomaly.anomalyDropPp, 70);

    const compacted = resolveCacheTelemetry(
      {
        inputTokens: 50_000,
        cachedInputTokens: 10_000,
        timestampMs: 20_000,
        model: 'gpt-6.2',
        compactedSincePrev: true,
      },
      {
        inputTokens: 50_000,
        cachedInputTokens: 45_000,
        timestampMs: 10_000,
        model: 'gpt-6.2',
        compactedSincePrev: false,
      },
      null,
    );
    assert.equal(compacted.anomalyDropPp, null);

    const cumulative = resolveCacheTelemetry(null, null, {
      inputTokens: 100_000,
      cachedInputTokens: 80_000,
      cacheWriteInputTokens: 0,
      outputTokens: 500,
      reasoningOutputTokens: 0,
      totalTokens: 100_500,
    });
    assert.equal(cumulative.isCumulativeFallback, true);
    assert.equal(cumulative.hitPercent, 80);
    assert.equal(cumulative.anomalyDropPp, null);
  });

  void it('guards decode tokens/sec against sub-200ms flush spikes and builds view model', () => {
    assert.equal(computeDecodeTokensPerSec(19, 1), null);
    assert.equal(computeDecodeTokensPerSec(10, 500), null);
    assert.equal(computeDecodeTokensPerSec(48, 1000), 48);

    const state = {
      ...createEmptySessionState('mcp'),
      model: 'gpt-6.2-sol',
      serviceTier: 'priority',
      sameCwdSessionCount: 2,
      pendingApproval: { toolName: 'exec', sinceMs: 1000 },
    };
    const vm = buildSnapshotViewModel(state, resolveEffectiveConfig(createDefaultHudConfig('full')), 2000);
    assert.equal(vm.model.serviceTier, 'Fast');
    assert.ok(vm.badges.some((b) => b.id === 'approval'));
    assert.ok(vm.badges.some((b) => b.id === 'multi-session'));
  });

  void it('suppresses default/normal service tiers and normalizes fast/priority to Fast', () => {
    const base = { ...createEmptySessionState('mcp'), model: 'gpt-5.4' };
    const cfg = resolveEffectiveConfig(createDefaultHudConfig('full'));
    assert.equal(buildSnapshotViewModel({ ...base, serviceTier: 'normal' }, cfg, 2000).model.serviceTier, null);
    assert.equal(buildSnapshotViewModel({ ...base, serviceTier: 'default' }, cfg, 2000).model.serviceTier, null);
    assert.equal(buildSnapshotViewModel({ ...base, serviceTier: 'fast' }, cfg, 2000).model.serviceTier, 'Fast');
    assert.equal(buildSnapshotViewModel({ ...base, serviceTier: 'priority' }, cfg, 2000).model.serviceTier, 'Fast');
  });

  void it('aggregates tool call frequencies by name sorted by running status then call count', () => {
    const activity = aggregateSessionActivity({
      tools: [
        {
          id: '1',
          name: 'read_file',
          target: 'a.ts',
          status: 'completed',
          startedAtMs: 100,
          completedAtMs: 200,
          durationMs: 100,
        },
        {
          id: '2',
          name: 'exec',
          target: 'git status',
          status: 'completed',
          startedAtMs: 300,
          completedAtMs: 400,
          durationMs: 100,
        },
        {
          id: '3',
          name: 'exec',
          target: 'pnpm test',
          status: 'failed',
          startedAtMs: 500,
          completedAtMs: 600,
          durationMs: 100,
        },
        {
          id: '4',
          name: 'apply_patch',
          target: 'b.ts',
          status: 'running',
          startedAtMs: 700,
          completedAtMs: null,
          durationMs: null,
        },
        {
          id: '5',
          name: 'exec',
          target: 'pnpm lint',
          status: 'completed',
          startedAtMs: 800,
          completedAtMs: 900,
          durationMs: 100,
        },
      ],
      skills: [],
      mcps: [],
      agents: [],
      loadedMcpServers: [],
      loadedSkills: [],
    });

    assert.deepEqual(
      activity.toolFrequencies.map((t) => [t.name, t.totalCount, t.runningCount, t.failedCount]),
      [
        ['apply_patch', 1, 1, 0],
        ['exec', 3, 0, 1],
        ['read_file', 1, 0, 0],
      ],
    );
  });

  void it('tracks invoked vs loaded skills and invoked vs mounted MCPs sorted by frequency', () => {
    const activity = aggregateSessionActivity({
      tools: [],
      skills: [
        { name: 'tdd', source: 'explicit', invokedCount: 1, lastUsedAtMs: 500 },
        { name: 'code-review', source: 'implicit', invokedCount: 3, lastUsedAtMs: 400 },
      ],
      mcps: [
        {
          id: 'm1',
          server: 'github',
          tool: 'get_pr',
          status: 'completed',
          startedAtMs: 100,
          completedAtMs: 200,
          durationMs: 100,
        },
        {
          id: 'm2',
          server: 'agy-fast',
          tool: 'batch_search',
          status: 'completed',
          startedAtMs: 300,
          completedAtMs: 350,
          durationMs: 50,
        },
        {
          id: 'm3',
          server: 'agy-fast',
          tool: 'apply_edits',
          status: 'completed',
          startedAtMs: 400,
          completedAtMs: 460,
          durationMs: 60,
        },
      ],
      agents: [],
      loadedMcpServers: ['agy-fast', 'context7', 'github', 'sqlite'],
      loadedSkills: ['tdd', 'code-review', 'unused-skill'],
    });

    assert.equal(activity.summary.skillsInvoked, 2);
    assert.equal(activity.summary.skillsLoaded, 3);
    assert.equal(activity.summary.mcpsInvoked, 2);
    assert.equal(activity.summary.mcpsMounted, 4);
    assert.deepEqual(
      activity.skills.map((s) => s.name),
      ['code-review', 'tdd', 'unused-skill'],
    );
    assert.deepEqual(
      activity.mcps.map((m) => [m.server, m.callCount]),
      [
        ['agy-fast', 2],
        ['github', 1],
        ['context7', 0],
        ['sqlite', 0],
      ],
    );
  });
});
