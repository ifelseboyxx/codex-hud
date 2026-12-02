import { readHudConfigLenient } from '../../collectors/config-store.ts';
import { createPassiveRolloutAdapter } from '../../collectors/host-adapter.ts';
import { resolveEffectiveConfig } from '../../domain/config.ts';
import { PRESET_IDS, type PresetId } from '../../domain/schema.ts';
import { buildSnapshotViewModel } from '../../domain/view-model.ts';
import {
  detectTerminalColorMode,
  isColorDisabledByEnv,
  isSshEnv,
  type RuntimeContext,
} from '../../platform/runtime-context.ts';
import { createWorkspaceRegularFileChecker } from '../../platform/safe-path.ts';
import { toSafeLocalFileUri } from '../../render/file-link.ts';
import { renderAnsiBar } from '../../render/surfaces/ansi-bar.ts';
import { renderMarkdownSnapshot } from '../../render/surfaces/markdown.ts';
import { renderTmuxBar } from '../../render/surfaces/tmux-bar.ts';
import {
  type CommandArgSpec,
  formatCommandHelp,
  getBoolArg,
  getStringArg,
  parseCommandArgs,
  parseIntRangeArg,
} from '../parse-args.ts';
import { findExistingSnapshotFilePath, persistMarkdownSnapshotIfChanged } from './snapshot.ts';

function createBarSpec(surface: 'bar' | 'tmux'): CommandArgSpec {
  return {
    name: surface,
    summary: surface === 'tmux' ? 'Render a single tmux-escaped HUD status line' : 'Render a single ANSI HUD frame',
    usage: `codex-hud ${surface} [options]`,
    options: {
      preset: {
        type: 'string',
        description: `Layout preset (${PRESET_IDS.join('|')})`,
        valueLabel: 'preset',
      },
      thread: { type: 'string', short: 't', description: 'Explicit Codex thread ID', valueLabel: 'id' },
      cwd: { type: 'string', description: 'Target workspace path for session correlation', valueLabel: 'dir' },
      width: { type: 'string', short: 'w', description: 'Terminal width in columns (20-500)', valueLabel: 'cols' },
      'single-line': { type: 'boolean', description: 'Join enabled rows into a single bar line' },
      'snapshot-link': {
        type: 'boolean',
        description: 'Persist 0o600 Markdown snapshot and attach clickable OSC 8 link',
      },
      'no-color': { type: 'boolean', description: 'Disable color styling' },
      json: { type: 'boolean', description: 'Output normalized SnapshotViewModel summary as JSON' },
    },
  };
}

export function runBarCommand(surface: 'bar' | 'tmux', argv: readonly string[], ctx: RuntimeContext): number {
  const spec = createBarSpec(surface);
  const parsedRes = parseCommandArgs(spec, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(spec));
    return 0;
  }

  const presetRaw = getStringArg(parsed, 'preset');
  if (presetRaw !== undefined && !(PRESET_IDS as readonly string[]).includes(presetRaw)) {
    ctx.stderr.write(`Error: Unknown preset '${presetRaw}'. Expected: ${PRESET_IDS.join(', ')}\n`);
    return 2;
  }

  const widthCheck = parseIntRangeArg(getStringArg(parsed, 'width'), 'width', 20, 500);
  if (!widthCheck.ok) {
    ctx.stderr.write(`Error: ${widthCheck.error}\n`);
    return 2;
  }
  const parsedWidth = widthCheck.value ?? ctx.stdout.columns;
  const loadedCfg = readHudConfigLenient(ctx, { defaultPreset: 'supplement' });
  const noColorFlag = getBoolArg(parsed, 'no-color');
  const detectedColorMode = noColorFlag ? 'none' : detectTerminalColorMode(ctx.env);
  const baseEff = resolveEffectiveConfig(loadedCfg.config, {
    termWidth: parsedWidth,
    detectedColorMode,
    presetOverride: presetRaw as PresetId | undefined,
  });
  const eff =
    baseEff.osc8Links && (noColorFlag || isColorDisabledByEnv(ctx.env) || isSshEnv(ctx.env))
      ? { ...baseEff, osc8Links: false }
      : baseEff;

  const adapter = createPassiveRolloutAdapter();
  const state = adapter.collect(ctx, {
    explicitThreadId: getStringArg(parsed, 'thread'),
    targetCwd: getStringArg(parsed, 'cwd'),
    requiredCollectors: eff.requiredCollectors,
  });
  const vm = buildSnapshotViewModel(state, eff, ctx.nowMs());

  if (getBoolArg(parsed, 'json')) {
    ctx.stdout.write(
      `${JSON.stringify({
        source: vm.source,
        threadId: vm.threadId,
        runState: vm.runState,
        elapsedSeconds: vm.elapsedSeconds,
        model: vm.model,
        permissions: vm.permissions,
        git: vm.git,
        context: vm.context,
        quota: vm.quota,
        performance: vm.performance,
        cost: vm.cost,
        activity: vm.activity.summary,
        badges: vm.badges,
      })}\n`,
    );
    return 0;
  }

  let snapshotUri: string | null = null;
  if (surface === 'bar' && eff.osc8Links) {
    const snapKey = vm.threadId ?? 'latest';
    let snapPath: string | null = null;
    if (getBoolArg(parsed, 'snapshot-link')) {
      const existsRegularFile = createWorkspaceRegularFileChecker(vm.cwd ?? undefined, ctx.platform);
      const renderedMd = renderMarkdownSnapshot(vm, { existsRegularFile });
      snapPath = persistMarkdownSnapshotIfChanged(ctx, snapKey, renderedMd.markdown, renderedMd.contentDigest);
    } else {
      snapPath = findExistingSnapshotFilePath(ctx, snapKey);
    }
    if (snapPath !== null) {
      snapshotUri = toSafeLocalFileUri(snapPath);
    }
  }

  const output =
    surface === 'tmux'
      ? renderTmuxBar(vm)
      : renderAnsiBar(vm, { singleLine: getBoolArg(parsed, 'single-line'), snapshotUri });
  if (output.length > 0) {
    ctx.stdout.write(`${output}\n`);
  }
  return 0;
}
