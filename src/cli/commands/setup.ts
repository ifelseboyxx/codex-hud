import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { nonEmptyStr } from '../../domain/guards.ts';
import { sanitizeTerminalText } from '../../domain/text.ts';
import type { RuntimeContext } from '../../platform/runtime-context.ts';
import { type CommandArgSpec, formatCommandHelp, getBoolArg, getStringArg, parseCommandArgs } from '../parse-args.ts';

const CODEX_CMD_TIMEOUT_MS = 5000;

const SETUP_SPEC: CommandArgSpec = {
  name: 'setup',
  summary: 'Register or inspect native Codex CLI MCP statusline provider without editing host TOML directly',
  usage: 'codex-hud setup [options]',
  options: {
    register: { type: 'boolean', description: 'Run official `codex mcp add` to register global codex-hud MCP server' },
    remove: { type: 'boolean', description: 'Run official `codex mcp remove codex-hud`' },
    check: { type: 'boolean', description: 'Run `codex mcp list` to verify registration' },
    'dry-run': { type: 'boolean', description: 'Print commands without executing them' },
    'mcp-bin': { type: 'string', description: 'Override MCP server binary or script path', valueLabel: 'path' },
  },
};

function buildSafeCodexEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [
    'PATH',
    'HOME',
    'USERPROFILE',
    'CODEX_HOME',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'LANG',
    'LC_ALL',
  ] as const) {
    const val = nonEmptyStr(env[key]);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function resolveMcpCommandArgs(cliScriptPath: string, overrideBin?: string): readonly string[] {
  if (overrideBin !== undefined && overrideBin.trim().length > 0) {
    const clean = overrideBin.trim();
    return clean.endsWith('.mjs') || clean.endsWith('.js') ? ['node', clean] : [clean];
  }
  const siblingMcp = path.join(path.dirname(cliScriptPath), 'mcp-statusline.mjs');
  if (existsSync(siblingMcp)) {
    return ['node', siblingMcp];
  }
  return ['codex-hud-mcp'];
}

function runCodexCliSubcommand(
  args: readonly string[],
  ctx: RuntimeContext,
): { readonly ok: boolean; readonly stdout: string; readonly stderr: string } {
  try {
    const stdout = execFileSync('codex', [...args], {
      env: buildSafeCodexEnv(ctx.env),
      encoding: 'utf8',
      timeout: CODEX_CMD_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, stdout, stderr: '' };
  } catch (err) {
    const rec = err as { stdout?: unknown; stderr?: unknown; message?: string };
    return {
      ok: false,
      stdout: typeof rec.stdout === 'string' ? rec.stdout : '',
      stderr: typeof rec.stderr === 'string' && rec.stderr.length > 0 ? rec.stderr : (rec.message ?? String(err)),
    };
  }
}

export function runSetupCommand(argv: readonly string[], ctx: RuntimeContext, cliScriptPath: string): number {
  const parsedRes = parseCommandArgs(SETUP_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(SETUP_SPEC));
    return 0;
  }

  const mcpCmd = resolveMcpCommandArgs(cliScriptPath, getStringArg(parsed, 'mcp-bin'));
  const dryRun = getBoolArg(parsed, 'dry-run');

  if (getBoolArg(parsed, 'remove')) {
    const args = ['mcp', 'remove', 'codex-hud'];
    if (dryRun) {
      ctx.stdout.write(`codex ${args.join(' ')}\n`);
      return 0;
    }
    const res = runCodexCliSubcommand(args, ctx);
    if (!res.ok) {
      ctx.stderr.write(`Failed to remove MCP server: ${res.stderr.trim()}\n`);
      return 1;
    }
    ctx.stdout.write('Removed global Codex MCP server "codex-hud".\n');
    return 0;
  }

  if (getBoolArg(parsed, 'check')) {
    const res = runCodexCliSubcommand(['mcp', 'list'], ctx);
    if (!res.ok) {
      ctx.stderr.write(`Unable to run 'codex mcp list': ${sanitizeTerminalText(res.stderr).trim()}\n`);
      return 1;
    }
    const cleanLines = res.stdout
      .split(/\r?\n/)
      .map((line) => sanitizeTerminalText(line))
      .join('\n');
    ctx.stdout.write(cleanLines.endsWith('\n') ? cleanLines : `${cleanLines}\n`);
    return 0;
  }

  if (getBoolArg(parsed, 'register')) {
    const args = ['mcp', 'add', 'codex-hud', '--', ...mcpCmd];
    if (dryRun) {
      ctx.stdout.write(`codex ${args.join(' ')}\n`);
      return 0;
    }
    const res = runCodexCliSubcommand(args, ctx);
    if (!res.ok) {
      ctx.stderr.write(`Failed to register MCP server via 'codex mcp add': ${res.stderr.trim()}\n`);
      return 1;
    }
    ctx.stdout.write(
      [
        'Registered global MCP server "codex-hud" via official Codex CLI.',
        'Next steps inside Codex CLI (>= 0.171.0):',
        '  1. Run /experimental and enable "Custom status line".',
        '  2. Run /statusline -> Choose a status line provider -> Codex HUD.',
        '',
      ].join('\n'),
    );
    return 0;
  }

  ctx.stdout.write(
    [
      'codex-hud Setup Guide (Zero-Credential, Zero-TOML-Mutation)',
      '',
      'Option A: Official Codex Plugin (recommended for zero-build updates)',
      '  codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist',
      '  codex plugin add codex-hud@codex-hud',
      '',
      'Option B: Register standalone MCP Statusline Provider via official Codex CLI',
      `  codex mcp add codex-hud -- ${mcpCmd.join(' ')}`,
      '  (Or run: codex-hud setup --register)',
      '',
      'Activate inside Codex CLI (>= 0.171.0):',
      '  1. /experimental -> enable "Custom status line"',
      '  2. /statusline   -> select "Codex HUD"',
      '',
      'Option C: Zero-experimental Companion Surfaces (works with any version or alongside magpie)',
      '  codex-hud watch          # live split-pane dashboard',
      '  codex-hud tmux           # tmux status-right string',
      '  codex-hud -p             # interactive popup inspector',
      '',
    ].join('\n'),
  );
  return 0;
}
