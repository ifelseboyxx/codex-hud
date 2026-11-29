import { readHudConfigLenient } from '../../collectors/config-store.ts';
import { createPassiveRolloutAdapter } from '../../collectors/host-adapter.ts';
import { resolveEffectiveConfig } from '../../domain/config.ts';
import { PRESET_IDS, type PresetId } from '../../domain/schema.ts';
import { buildSnapshotViewModel } from '../../domain/view-model.ts';
import { detectTerminalColorMode, type RuntimeContext } from '../../platform/runtime-context.ts';
import { type InspectorTab, renderInspectorFrame } from '../../render/surfaces/inspector.ts';
import {
  type CommandArgSpec,
  formatCommandHelp,
  getBoolArg,
  getStringArg,
  parseCommandArgs,
  parseIntRangeArg,
} from '../parse-args.ts';
import { isInteractiveTty, runAltScreenTtySession, type TtyInputStream, type TtyOutputStream } from '../tty-session.ts';
import { handleInspectorKey } from './snapshot.ts';

const WATCH_SPEC: CommandArgSpec = {
  name: 'watch',
  summary: 'Live companion inspector dashboard outside Codex TUI',
  usage: 'codex-hud watch [options]',
  options: {
    preset: {
      type: 'string',
      description: `Layout preset (${PRESET_IDS.join('|')})`,
      valueLabel: 'preset',
    },
    thread: { type: 'string', short: 't', description: 'Explicit Codex thread ID', valueLabel: 'id' },
    cwd: { type: 'string', description: 'Target workspace directory', valueLabel: 'dir' },
    interval: {
      type: 'string',
      description: 'Refresh interval in milliseconds (250-10000)',
      valueLabel: 'ms',
    },
    once: { type: 'boolean', description: 'Render one frame and exit without alt-screen loop' },
    'no-color': { type: 'boolean', description: 'Disable color output' },
  },
};

export async function runWatchCommand(argv: readonly string[], ctx: RuntimeContext): Promise<number> {
  const parsedRes = parseCommandArgs(WATCH_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(WATCH_SPEC));
    return 0;
  }

  const presetRaw = getStringArg(parsed, 'preset');
  if (presetRaw !== undefined && !(PRESET_IDS as readonly string[]).includes(presetRaw)) {
    ctx.stderr.write(`Error: Unknown preset '${presetRaw}'. Expected: ${PRESET_IDS.join(', ')}\n`);
    return 2;
  }

  const loadedCfg = readHudConfigLenient(ctx, { defaultPreset: 'supplement' });
  const intervalCheck = parseIntRangeArg(getStringArg(parsed, 'interval'), 'interval', 250, 10_000);
  if (!intervalCheck.ok) {
    ctx.stderr.write(`Error: ${intervalCheck.error}\n`);
    return 2;
  }
  const intervalMs = intervalCheck.value ?? loadedCfg.config.refreshMs;

  const adapter = createPassiveRolloutAdapter();
  const threadId = getStringArg(parsed, 'thread');
  const targetCwd = getStringArg(parsed, 'cwd');
  const noColor = getBoolArg(parsed, 'no-color');

  const navState: { activeTab: InspectorTab; scrollOffset: number } = {
    activeTab: 'overview',
    scrollOffset: 0,
  };

  const renderCurrent = (interactiveHint: boolean): string => {
    const colorMode = noColor ? 'none' : detectTerminalColorMode(ctx.env);
    const eff = resolveEffectiveConfig(loadedCfg.config, {
      termWidth: ctx.stdout.columns ?? 120,
      detectedColorMode: colorMode,
      presetOverride: presetRaw as PresetId | undefined,
    });
    const state = adapter.collect(ctx, { explicitThreadId: threadId, targetCwd });
    const vm = buildSnapshotViewModel(state, eff, ctx.nowMs(), { utcOffsetMinutes: ctx.utcOffsetMinutes });
    return renderInspectorFrame(vm, {
      activeTab: navState.activeTab,
      scrollOffset: navState.scrollOffset,
      maxRows: interactiveHint ? (ctx.stdout.rows ?? 32) : undefined,
      interactiveHint,
    });
  };

  const ttyIn = ctx.stdin as unknown as TtyInputStream;
  const ttyOut = ctx.stdout as unknown as TtyOutputStream;
  if (getBoolArg(parsed, 'once') || !isInteractiveTty(ttyIn, ttyOut)) {
    ctx.stdout.write(`${renderCurrent(false)}\n`);
    return 0;
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  try {
    await runAltScreenTtySession<void>({
      stdin: ttyIn,
      stdout: ttyOut,
      render: () => {
        if (timer === null) {
          timer = setInterval(() => {
            ttyOut.write(`\x1b[2J\x1b[H${renderCurrent(true)}`);
          }, intervalMs);
        }
        return renderCurrent(true);
      },
      onKey: (key, finish) => {
        const res = handleInspectorKey(key, navState);
        if (res === 'quit') finish(undefined);
      },
      onEscTimeout: (finish) => finish(undefined),
    });
  } finally {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }
  return 0;
}
