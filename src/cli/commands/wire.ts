import type { RuntimeContext } from '../../platform/runtime-context.ts';
import { inspectCodexHooksStatus, unwireCodexHooks, wireCodexHooks } from '../installer/hooks-config.ts';
import { type CommandArgSpec, formatCommandHelp, getBoolArg, getStringArg, parseCommandArgs } from '../parse-args.ts';

function createWireSpec(mode: 'wire' | 'unwire'): CommandArgSpec {
  return {
    name: mode,
    summary:
      mode === 'wire'
        ? 'Append optional async passive observer hooks for instant approval and tool updates'
        : 'Remove strictly codex-hud-owned passive hooks while preserving foreign user hooks',
    usage: `codex-hud ${mode} [options]`,
    options: {
      status: { type: 'boolean', description: 'Inspect current hook wiring status without writing' },
      script: { type: 'string', description: 'Override canonical codex-hud CLI script path', valueLabel: 'path' },
    },
  };
}

export function runWireCommand(
  mode: 'wire' | 'unwire',
  argv: readonly string[],
  ctx: RuntimeContext,
  defaultCliScriptPath: string,
): number {
  const spec = createWireSpec(mode);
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

  const scriptPath = getStringArg(parsed, 'script') ?? defaultCliScriptPath;
  if (getBoolArg(parsed, 'status')) {
    const st = inspectCodexHooksStatus(ctx, scriptPath);
    ctx.stdout.write(
      `${JSON.stringify(
        {
          hooksPath: st.hooksPath,
          exists: st.exists,
          validJson: st.validJson,
          parseError: st.parseError,
          wiredEvents: st.wiredEvents,
          foreignGroups: st.foreignGroups,
        },
        null,
        2,
      )}\n`,
    );
    return st.validJson ? 0 : 1;
  }

  try {
    if (mode === 'wire') {
      const res = wireCodexHooks(ctx, scriptPath);
      ctx.stdout.write(
        [
          `Wired codex-hud async hooks in ${res.hooksPath}`,
          `  Command:   ${res.command}`,
          `  Added:     ${res.addedEvents.length} event(s)`,
          `  Updated:   ${res.updatedEvents.length} event(s)`,
          `  Unchanged: ${res.unchangedEvents.length} event(s)`,
          'Note: Open /hooks in Codex CLI to review and approve newly appended hooks.',
          '      If you also use inline hook sections in Codex global config, note that Codex merges both sources.',
          '',
        ].join('\n'),
      );
      return 0;
    }

    const res = unwireCodexHooks(ctx, scriptPath);
    ctx.stdout.write(
      [
        `Unwired codex-hud hooks from ${res.hooksPath}`,
        `  Removed events:   ${res.removedEvents.length}`,
        `  Foreign preserved: ${res.remainingForeignGroups} group(s)`,
      ].join('\n') + '\n',
    );
    if (res.shiftedDownstreamEvents.length > 0) {
      ctx.stdout.write(
        `Notice: Downstream user hooks shifted index in [${res.shiftedDownstreamEvents.join(', ')}]; review /hooks in Codex CLI.\n`,
      );
    }
    return 0;
  } catch (err) {
    ctx.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
