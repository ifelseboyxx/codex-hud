import path from 'node:path';

import { getHudConfigFilePath, readHudConfigStrict } from '../../collectors/config-store.ts';
import { applyConfigSetAssignment, createDefaultHudConfig } from '../../domain/config.ts';
import { HUD_CONFIG_LOCK_FILENAME } from '../../domain/path-policy.ts';
import { CONFIG_FIELDS, type ConfigFieldKey, PRESET_IDS, type HudConfig, type PresetId } from '../../domain/schema.ts';
import { ensurePrivateDirSync, serializeJsonBuffer, writeHudCacheFile } from '../../platform/atomic-fs.ts';
import { withFileLocksSync } from '../../platform/file-lock.ts';
import {
  detectTerminalColorMode,
  resolveCodexHome,
  resolveHudHome,
  type RuntimeContext,
} from '../../platform/runtime-context.ts';
import { assertNotInsideCodexHome } from '../../platform/safe-path.ts';
import {
  createConfigureTuiState,
  reduceConfigureTuiKey,
  renderConfigureTuiFrame,
} from '../../render/surfaces/configure-tui.ts';
import {
  type CommandArgSpec,
  formatCommandHelp,
  getBoolArg,
  getStringArg,
  getStringListArg,
  parseCommandArgs,
} from '../parse-args.ts';
import { isInteractiveTty, runAltScreenTtySession, type TtyInputStream, type TtyOutputStream } from '../tty-session.ts';

const CONFIGURE_SPEC: CommandArgSpec = {
  name: 'configure',
  summary: 'View or update Hud Home configuration (hud-config.json)',
  usage: 'codex-hud configure [options]',
  options: {
    show: { type: 'boolean', description: 'Print current effective configuration as JSON' },
    preset: {
      type: 'string',
      description: `Apply layout preset (${PRESET_IDS.join('|')})`,
      valueLabel: 'preset',
    },
    set: {
      type: 'string',
      multiple: true,
      description: 'Set field as key=value (repeatable)',
      valueLabel: 'k=v',
    },
    reset: { type: 'boolean', description: 'Reset configuration to default values' },
    interactive: { type: 'boolean', short: 'i', description: 'Launch interactive two-level TUI configurator' },
    fields: { type: 'boolean', description: 'List all schema-defined configuration keys' },
  },
};

function saveHudConfigChecked(
  ctx: RuntimeContext,
  payload: HudConfig | Readonly<Record<string, unknown>>,
  expectedSha256: string | null,
): { readonly ok: true; readonly filePath: string } | { readonly ok: false; readonly error: string } {
  const codexHome = resolveCodexHome(ctx);
  const { configDir } = resolveHudHome(ctx);
  const lockPath = path.join(configDir, HUD_CONFIG_LOCK_FILENAME);
  assertNotInsideCodexHome(configDir, codexHome, ctx.platform);
  assertNotInsideCodexHome(lockPath, codexHome, ctx.platform);
  ensurePrivateDirSync(configDir, ctx.platform);

  return withFileLocksSync([lockPath], () => {
    const current = readHudConfigStrict(ctx);
    if (current.sha256 !== expectedSha256) {
      return {
        ok: false,
        error: 'Configuration changed concurrently on disk (SHA-256 mismatch); please retry.',
      };
    }
    const filePath = getHudConfigFilePath(ctx);
    const written = writeHudCacheFile(filePath, serializeJsonBuffer(payload), {
      codexHome,
      hudRoot: configDir,
      platform: ctx.platform,
    });
    if (!written) {
      return { ok: false, error: `Failed to write configuration to ${filePath}` };
    }
    return { ok: true, filePath };
  });
}

export async function runConfigureCommand(argv: readonly string[], ctx: RuntimeContext): Promise<number> {
  const parsedRes = parseCommandArgs(CONFIGURE_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(CONFIGURE_SPEC));
    return 0;
  }

  if (getBoolArg(parsed, 'fields')) {
    for (const field of CONFIG_FIELDS) {
      const choices = field.options ? ` (${field.options.join('|')})` : '';
      ctx.stdout.write(`${field.key.padEnd(20)} [${field.kind}]${choices} - ${field.description}\n`);
    }
    return 0;
  }

  let loaded: ReturnType<typeof readHudConfigStrict>;
  try {
    loaded = readHudConfigStrict(ctx);
  } catch (err) {
    ctx.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const presetArg = getStringArg(parsed, 'preset');
  const setArgs = getStringListArg(parsed, 'set');
  const resetFlag = getBoolArg(parsed, 'reset');
  const showFlag = getBoolArg(parsed, 'show');
  const interactiveFlag = getBoolArg(parsed, 'interactive');

  if (showFlag || (!presetArg && setArgs.length === 0 && !resetFlag && !interactiveFlag)) {
    ctx.stdout.write(`${JSON.stringify(loaded.config, null, 2)}\n`);
    return 0;
  }

  if (interactiveFlag) {
    const ttyIn = ctx.stdin as unknown as TtyInputStream;
    const ttyOut = ctx.stdout as unknown as TtyOutputStream;
    if (!isInteractiveTty(ttyIn, ttyOut)) {
      ctx.stderr.write(
        'Error: --interactive requires a TTY. Use --set key=value or --preset in non-interactive shells.\n',
      );
      return 2;
    }
    let state = createConfigureTuiState(loaded.config);
    const result = await runAltScreenTtySession<HudConfig | null>({
      stdin: ttyIn,
      stdout: ttyOut,
      render: () =>
        renderConfigureTuiFrame(state, {
          termWidth: ttyOut.columns ?? 100,
          detectedColorMode: detectTerminalColorMode(ctx.env),
        }),
      onKey: (key, finish) => {
        const action = reduceConfigureTuiKey(state, key);
        if (action.kind === 'cancel') finish(null);
        else if (action.kind === 'save') finish(action.config);
        else state = action.state;
      },
      onEscTimeout: (finish) => {
        const action = reduceConfigureTuiKey(state, '\x1b');
        if (action.kind === 'cancel') finish(null);
        else if (action.kind === 'save') finish(action.config);
        else state = action.state;
      },
    });
    if (result === null) {
      ctx.stdout.write('Cancelled without saving.\n');
      return 0;
    }
    const saved = saveHudConfigChecked(ctx, result, loaded.sha256);
    if (!saved.ok) {
      ctx.stderr.write(`Error: ${saved.error}\n`);
      return 1;
    }
    ctx.stdout.write(`Saved configuration to ${saved.filePath}\n`);
    return 0;
  }

  let next = resetFlag ? createDefaultHudConfig('full') : loaded.config;
  let explicitPresetSet = resetFlag || presetArg !== undefined || loaded.rawOnDisk?.preset !== undefined;
  const touchedKeys = new Set<ConfigFieldKey>();

  if (presetArg !== undefined) {
    if (!(PRESET_IDS as readonly string[]).includes(presetArg)) {
      ctx.stderr.write(`Error: Unknown preset '${presetArg}'. Expected: ${PRESET_IDS.join(', ')}\n`);
      return 2;
    }
    const applied = applyConfigSetAssignment('preset', presetArg as PresetId, next);
    if (!applied.ok) {
      ctx.stderr.write(`Error: ${applied.error}\n`);
      return 2;
    }
    next = applied.config;
  }

  for (const assignment of setArgs) {
    const eqIdx = assignment.indexOf('=');
    if (eqIdx <= 0) {
      ctx.stderr.write(`Error: Expected key=value in --set '${assignment}'\n`);
      return 2;
    }
    const key = assignment.slice(0, eqIdx).trim() as ConfigFieldKey;
    const applied = applyConfigSetAssignment(key, assignment.slice(eqIdx + 1), next);
    if (!applied.ok) {
      ctx.stderr.write(`Error: ${applied.error}\n`);
      return 2;
    }
    next = applied.config;
    touchedKeys.add(key);
    if (key === 'preset') explicitPresetSet = true;
  }

  let payloadToSave: Readonly<Record<string, unknown>>;
  if (explicitPresetSet) {
    payloadToSave = next as unknown as Record<string, unknown>;
  } else {
    const sparse: Record<string, unknown> = loaded.rawOnDisk ? { v: 1, ...loaded.rawOnDisk } : { v: 1 };
    for (const k of touchedKeys) {
      sparse[k] = next[k];
    }
    payloadToSave = sparse;
  }

  const saved = saveHudConfigChecked(ctx, payloadToSave, loaded.sha256);
  if (!saved.ok) {
    ctx.stderr.write(`Error: ${saved.error}\n`);
    return 1;
  }
  ctx.stdout.write(`Updated ${saved.filePath}\n`);
  return 0;
}
