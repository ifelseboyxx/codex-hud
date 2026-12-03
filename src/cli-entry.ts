#!/usr/bin/env node
import { fileURLToPath } from 'node:url';

import { runBarCommand } from './cli/commands/bar.ts';
import { runCleanCommand } from './cli/commands/clean.ts';
import { runConfigureCommand } from './cli/commands/configure.ts';
import { runDoctorCommand } from './cli/commands/doctor.ts';
import { runHookIngestCommand } from './cli/commands/hook-ingest.ts';
import { runPreviewCommand } from './cli/commands/preview.ts';
import { runSetupCommand } from './cli/commands/setup.ts';
import { runSnapshotCommand } from './cli/commands/snapshot.ts';
import { runWatchCommand } from './cli/commands/watch.ts';
import { runWireCommand } from './cli/commands/wire.ts';
import { CODEX_HUD_VERSION, isSupportedNodeVersion, NODE_RANGE_LABEL } from './domain/guards.ts';
import { awaitMcpServerWithSignals, createMcpStatuslineServer } from './mcp/statusline-server.ts';
import { isMainEntry } from './platform/main-entry.ts';
import { createRuntimeContext, type RuntimeContext } from './platform/runtime-context.ts';

function formatRootHelp(): string {
  return [
    `codex-hud ${CODEX_HUD_VERSION} - Zero-credential live terminal HUD & native MCP statusline provider for Codex CLI`,
    '',
    'Usage: codex-hud <command> [options]',
    '',
    'Commands:',
    '  mcp-statusline   Run native Codex CLI stdio MCP Statusline Provider (<20ms responses)',
    '  watch            Live split-pane companion dashboard outside Codex TUI',
    '  bar              Render a single ANSI status bar frame',
    '  tmux             Render a tmux-escaped status-right line (# -> ##)',
    '  snapshot (-p)    Inspect full Activity Snapshot, list --sessions, or emit 0o600 Markdown',
    '  preview          Render deterministic offline previews across presets and surfaces',
    '  configure        View or update Hud Home configuration (--show, --set, --preset, -i)',
    '  setup            Register or check codex-hud via official `codex mcp add` / plugin guide',
    '  wire / unwire    Append or cleanly remove optional async passive Codex lifecycle hooks',
    '  hook-ingest      Internal passive hook observer (async, bounded stdin, always exit 0)',
    '  doctor           Isolated read-only environment, host contract, and permission check',
    '  clean            Remove expired or all owned cache/snapshot files in Hud Home',
    '',
    'Global Options:',
    '  -p, --popup      Shorthand for `codex-hud snapshot --popup`',
    '  -v, --version    Print version',
    '  -h, --help       Show this help message',
    '',
  ].join('\n');
}

export async function runCli(
  argv: readonly string[],
  ctx: RuntimeContext = createRuntimeContext(),
  cliScriptPath: string = fileURLToPath(import.meta.url),
): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    ctx.stdout.write(formatRootHelp());
    return 0;
  }
  if (cmd === '-v' || cmd === '--version' || cmd === 'version') {
    ctx.stdout.write(`codex-hud ${CODEX_HUD_VERSION}\n`);
    return 0;
  }
  if (cmd === '-p' || cmd === '--popup') {
    return await runSnapshotCommand(rest, ctx, { forcePopup: true });
  }
  switch (cmd) {
    case 'watch':
      return await runWatchCommand(rest, ctx);
    case 'bar':
      return runBarCommand('bar', rest, ctx);
    case 'tmux':
      return runBarCommand('tmux', rest, ctx);
    case 'snapshot':
      return await runSnapshotCommand(rest, ctx);
    case 'preview':
      return runPreviewCommand(rest, ctx);
    case 'configure':
      return await runConfigureCommand(rest, ctx);
    case 'setup':
      return runSetupCommand(rest, ctx, cliScriptPath);
    case 'wire':
      return runWireCommand('wire', rest, ctx, cliScriptPath);
    case 'unwire':
      return runWireCommand('unwire', rest, ctx, cliScriptPath);
    case 'hook-ingest':
      return await runHookIngestCommand(rest, ctx);
    case 'doctor':
      return runDoctorCommand(rest, ctx, cliScriptPath);
    case 'clean':
      return runCleanCommand(rest, ctx);
    case 'mcp-statusline': {
      const server = createMcpStatuslineServer(ctx);
      await awaitMcpServerWithSignals(server);
      return 0;
    }
    default:
      ctx.stderr.write(`Unknown command '${cmd}'. Run 'codex-hud --help' for usage.\n`);
      return 2;
  }
}

if (isMainEntry(import.meta.url)) {
  if (!isSupportedNodeVersion(process.versions.node)) {
    process.stderr.write(`codex-hud requires Node ${NODE_RANGE_LABEL} (found ${process.versions.node})\n`);
    process.exitCode = 1;
  } else {
    void runCli(process.argv.slice(2))
      .then((code) => {
        if (code !== 0) process.exitCode = code;
      })
      .catch((err: unknown) => {
        process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exitCode = 1;
      });
  }
}
