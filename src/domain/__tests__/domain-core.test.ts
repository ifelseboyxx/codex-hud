import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { aggregateSessionActivity } from '../activity.ts';
import { applyConfigSetAssignment, createDefaultHudConfig, parseHudConfig, resolveEffectiveConfig } from '../config.ts';
import { isSemverAtLeast } from '../guards.ts';
import { formatHookCommand, isOwnedHookCommand, unwrapHookCommandScriptPath } from '../hook-ownership.ts';
import { isAllowedCodexRelativePath } from '../path-policy.ts';
import { formatRemainingQuotaPct, resolveQuotaState } from '../quota.ts';
import { createEmptySessionState } from '../session-state.ts';
import {
  computeDecodeTokensPerSec,
  formatQuotaCountdown,
  formatSessionElapsed,
  formatTpsText,
  formatTtftMs,
  resolveCacheTelemetry,
} from '../telemetry.ts';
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

  void it('computes quota countdowns and depletion pace forecasts accurately across 5h and 7d windows', () => {
    const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
    const nowSec = nowMs / 1000;
    const resolved = resolveQuotaState(
      {
        limitId: 'codex',
        primary: { usedPercent: 42, windowMinutes: 300, resetsAtSec: nowSec + 13_860 }, // 3h51m left, 1h09m elapsed
        secondary: { usedPercent: 58, windowMinutes: 10_080, resetsAtSec: nowSec + 370_800 }, // 4d7h left
        observedAtMs: nowMs - 5000,
        isCrossSessionFallback: false,
      },
      nowMs,
      1800,
    );
    assert.ok(resolved !== null);
    const w5h = resolved.windows[0];
    const w7d = resolved.windows[1];
    assert.ok(w5h !== undefined && w7d !== undefined);
    assert.equal(w5h.remainingPercent, 58);
    assert.equal(w5h.remainingSeconds, 13_860);
    assert.equal(formatQuotaCountdown(w5h.remainingSeconds!), '3h51m');
    assert.equal(w5h.pace?.status, 'depleting');
    assert.ok(w5h.pace?.etaToZeroSec !== null && w5h.pace.etaToZeroSec > 0);

    assert.equal(w7d.remainingPercent, 42);
    assert.equal(w7d.remainingSeconds, 370_800);
    assert.equal(formatQuotaCountdown(w7d.remainingSeconds!), '4d7h');
    assert.equal(w7d.pace?.status, 'depleting');
    assert.equal(formatQuotaCountdown(w7d.pace!.etaToZeroSec!), '1d23h');

    assert.deepEqual(formatRemainingQuotaPct(100), { text: '100%', isFull: true });
    assert.deepEqual(formatRemainingQuotaPct(99.4), { text: '99%', isFull: false });
    assert.deepEqual(formatRemainingQuotaPct(0.4), { text: '<1%', isFull: false });
  });

  void it('marks expired quota windows and omits countdown/pace when resetsAtSec is missing or expired', () => {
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
    assert.equal(resolved?.windows[0]?.remainingSeconds, 0);
    assert.equal(resolved?.windows[0]?.pace, null);
    assert.equal(resolved?.windows[1]?.windowExpired, false);
    assert.equal(resolved?.windows[1]?.remainingSeconds, null);
    assert.equal(resolved?.windows[1]?.pace, null);
  });

  void it('formats session elapsed time, token/s, TTFT, and compact git status flags', () => {
    assert.equal(formatSessionElapsed(15), '<1m');
    assert.equal(formatSessionElapsed(120), '2m');
    assert.equal(formatSessionElapsed(10 * 3600 + 35 * 60), '10h 35m');
    assert.equal(formatSessionElapsed(2 * 86400 + 4 * 3600), '2d 4h');
    assert.equal(formatTpsText(284.4), '284 token/s');
    assert.equal(formatTpsText(51.1), '51.1 token/s');
    assert.equal(formatTpsText(50.0), '50 token/s');
    assert.equal(formatTtftMs(850), '850ms');
    assert.equal(formatTtftMs(2450), '2.5s');
    assert.equal(formatTtftMs(2000), '2s');

    const cfg = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const vm = buildSnapshotViewModel(
      {
        ...createEmptySessionState('mcp'),
        cwd: '/work/codex-hud',
        sessionStartedAtMs: 1_000_000,
        git: {
          branch: 'fix/test',
          detached: false,
          dirty: true,
          staged: 1,
          unstaged: 2,
          untracked: 1,
          deleted: 0,
          renamed: 0,
          conflicted: 0,
          stash: 1,
          ahead: 2,
          behind: 1,
        },
      },
      cfg,
      1_000_000 + 125_000,
    );
    assert.equal(vm.cwdBasename, 'codex-hud');
    assert.equal(vm.elapsedSeconds, 125);
    assert.equal(vm.git?.changedFiles, 3);
    assert.equal(vm.git?.flags, '');
    assert.equal(vm.git?.aheadBehind, '↑2↓1');
    assert.equal(vm.git?.summary, 'fix/test ↑2↓1');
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

  void it('aggregates tool call frequencies sorted by running, then failed, then call count', () => {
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
          id: '1b',
          name: 'read_file',
          target: 'b.ts',
          status: 'completed',
          startedAtMs: 210,
          completedAtMs: 250,
          durationMs: 40,
        },
        {
          id: '1c',
          name: 'read_file',
          target: 'c.ts',
          status: 'completed',
          startedAtMs: 260,
          completedAtMs: 290,
          durationMs: 30,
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
        ['exec', 2, 0, 1],
        ['read_file', 3, 0, 0],
      ],
    );
  });

  void it('tracks failed subagents separately from running and completed counts', () => {
    const activity = aggregateSessionActivity({
      tools: [],
      skills: [],
      mcps: [],
      agents: [
        {
          threadId: 'a1',
          name: 'standards',
          role: 'reviewer',
          model: 'gpt-5.3-codex',
          reasoningEffort: 'high',
          status: 'failed',
          updatedAtMs: 900,
        },
        {
          threadId: 'a2',
          name: 'spec',
          role: 'reviewer',
          model: 'gpt-5.3-codex',
          reasoningEffort: 'high',
          status: 'completed',
          updatedAtMs: 800,
        },
      ],
      loadedMcpServers: [],
      loadedSkills: [],
    });

    assert.equal(activity.summary.agentsFailed, 1);
    assert.equal(activity.summary.agentsRunning, 0);
    assert.equal(activity.summary.agentsTotal, 2);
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

  void it('filters Codex built-in pseudo-MCP servers while retaining external mounted and invoked MCPs', () => {
    const activity = aggregateSessionActivity({
      tools: [],
      skills: [],
      mcps: [
        {
          id: 'm1',
          server: 'cua_repl',
          tool: 'js',
          status: 'completed',
          startedAtMs: 1,
          completedAtMs: 2,
          durationMs: 1,
        },
        {
          id: 'm2',
          server: 'codex-hud',
          tool: 'status',
          status: 'completed',
          startedAtMs: 3,
          completedAtMs: 4,
          durationMs: 1,
        },
        {
          id: 'm3',
          server: 'figma',
          tool: 'get_design',
          status: 'completed',
          startedAtMs: 5,
          completedAtMs: 6,
          durationMs: 1,
        },
      ],
      agents: [],
      loadedMcpServers: [
        'codex_apps',
        'codex_tui',
        'codex_hud',
        'codex-hud',
        'node_repl',
        'cua_repl',
        'figma',
        'showdoc',
      ],
      loadedSkills: [],
    });
    assert.equal(activity.summary.mcpsMounted, 2);
    assert.equal(activity.summary.mcpsInvoked, 1);
    assert.deepEqual(
      activity.mcps.map((m) => [m.server, m.status, m.callCount]),
      [
        ['figma', 'completed', 1],
        ['showdoc', 'mounted', 0],
      ],
    );
  });
});
