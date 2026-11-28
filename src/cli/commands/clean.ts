import { sweepHudCacheFiles } from '../../collectors/hook-state.ts';
import { resolveHudHome, type RuntimeContext } from '../../platform/runtime-context.ts';
import { type CommandArgSpec, formatCommandHelp, getBoolArg, parseCommandArgs } from '../parse-args.ts';

const CLEAN_SPEC: CommandArgSpec = {
  name: 'clean',
  summary: 'Remove expired or all owned cache, hook-state, and snapshot files from Hud Home',
  usage: 'codex-hud clean [options]',
  options: {
    all: { type: 'boolean', description: 'Remove all owned cache/snapshot files regardless of TTL' },
  },
};

export function runCleanCommand(argv: readonly string[], ctx: RuntimeContext): number {
  const parsedRes = parseCommandArgs(CLEAN_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(CLEAN_SPEC));
    return 0;
  }

  const { cacheDir } = resolveHudHome(ctx);
  const removeAll = getBoolArg(parsed, 'all');
  const removed = sweepHudCacheFiles(ctx, { removeAll });
  ctx.stdout.write(`Cleaned ${removed} owned file(s) in ${cacheDir} (Codex Home untouched).\n`);
  return 0;
}
