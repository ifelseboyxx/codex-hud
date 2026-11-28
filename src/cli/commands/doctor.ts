import { execFileSync } from 'node:child_process';

import { readHudConfigStrict } from '../../collectors/config-store.ts';
import { listRecentCodexSessions } from '../../collectors/session-resolver.ts';
import {
  isSemverAtLeast,
  isSupportedNodeVersion,
  MIN_MCP_BASELINE_SEMVER,
  MIN_MCP_V2_SEMVER,
  NODE_RANGE_LABEL,
  nonEmptyStr,
} from '../../domain/guards.ts';
import { lstatIfPresentSync, POSIX_MODE_MASK } from '../../platform/atomic-fs.ts';
import { resolveCodexHome, resolveHudHome, type RuntimeContext } from '../../platform/runtime-context.ts';
import { inspectCodexHooksStatus } from '../installer/hooks-config.ts';
import { type CommandArgSpec, formatCommandHelp, getBoolArg, parseCommandArgs } from '../parse-args.ts';

const PROBE_TIMEOUT_MS = 3000;

const DOCTOR_SPEC: CommandArgSpec = {
  name: 'doctor',
  summary: 'Run isolated read-only environment, host contract, and permission diagnostics',
  usage: 'codex-hud doctor [options]',
  options: {
    json: { type: 'boolean', description: 'Output machine-readable JSON diagnostic report' },
  },
};

export interface DoctorCheckItem {
  readonly id: string;
  readonly status: 'pass' | 'warn' | 'fail';
  readonly detail: string;
}

function buildMinimalProbeEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'CODEX_HOME', 'LANG', 'LC_ALL'] as const) {
    const val = nonEmptyStr(env[key]);
    if (val !== undefined) out[key] = val;
  }
  return out;
}

function probeCodexVersion(ctx: RuntimeContext): string | null {
  try {
    const out = execFileSync('codex', ['--version'], {
      env: buildMinimalProbeEnv(ctx.env),
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(out);
    return match?.[1] ?? (out.length > 0 ? out : null);
  } catch {
    return null;
  }
}

function probeCodexMcpRegistration(ctx: RuntimeContext): 'registered' | 'unregistered' | 'unavailable' {
  try {
    const out = execFileSync('codex', ['mcp', 'list'], {
      env: buildMinimalProbeEnv(ctx.env),
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /\bcodex-hud\b/.test(out) ? 'registered' : 'unregistered';
  } catch {
    return 'unavailable';
  }
}

function runDoctorChecks(ctx: RuntimeContext, cliScriptPath: string): DoctorCheckItem[] {
  const checks: DoctorCheckItem[] = [];
  const nodeVersion = process.versions.node;
  checks.push({
    id: 'node-version',
    status: isSupportedNodeVersion(nodeVersion) ? 'pass' : 'fail',
    detail: `Node ${nodeVersion} (required ${NODE_RANGE_LABEL})`,
  });

  const codexVer = probeCodexVersion(ctx);
  if (codexVer === null) {
    checks.push({ id: 'codex-cli', status: 'warn', detail: 'codex CLI not found on PATH' });
  } else {
    const hasNative = isSemverAtLeast(
      codexVer,
      MIN_MCP_BASELINE_SEMVER[0],
      MIN_MCP_BASELINE_SEMVER[1],
      MIN_MCP_BASELINE_SEMVER[2],
    );
    const hasV2 = isSemverAtLeast(codexVer, MIN_MCP_V2_SEMVER[0], MIN_MCP_V2_SEMVER[1], MIN_MCP_V2_SEMVER[2]);
    checks.push({
      id: 'codex-cli',
      status: hasNative ? 'pass' : 'warn',
      detail: `codex-cli ${codexVer} (native MCP statusline: ${hasNative ? (hasV2 ? 'v2' : 'baseline') : 'unsupported; use watch/tmux'})`,
    });
  }

  const mcpStatus = probeCodexMcpRegistration(ctx);
  checks.push({
    id: 'mcp-registration',
    status: mcpStatus === 'registered' ? 'pass' : 'warn',
    detail:
      mcpStatus === 'registered'
        ? 'codex-hud MCP server found in `codex mcp list`'
        : mcpStatus === 'unregistered'
          ? 'codex-hud not registered yet (run `codex-hud setup --register` or install Codex Plugin)'
          : 'skipped (`codex mcp list` unavailable)',
  });

  const codexHome = resolveCodexHome(ctx);
  const codexStat = lstatIfPresentSync(codexHome);
  if (codexStat === null || !codexStat.isDirectory()) {
    checks.push({ id: 'codex-home', status: 'warn', detail: `Codex Home not found at ${codexHome}` });
  } else {
    const sessions = listRecentCodexSessions(ctx);
    checks.push({
      id: 'codex-home',
      status: 'pass',
      detail: `${codexHome} readable (${sessions.length} recent user session(s) discovered, zero writes by codex-hud)`,
    });
  }

  const hudHome = resolveHudHome(ctx);
  for (const [label, dirPath] of [
    ['hud-config-dir', hudHome.configDir],
    ['hud-cache-dir', hudHome.cacheDir],
  ] as const) {
    const st = lstatIfPresentSync(dirPath);
    if (st === null) {
      checks.push({ id: label, status: 'pass', detail: `${dirPath} (will be created with 0o700 on first write)` });
    } else if (ctx.platform !== 'win32' && (st.mode & 0o077) !== 0) {
      checks.push({
        id: label,
        status: 'warn',
        detail: `${dirPath} has loose permissions 0o${(st.mode & POSIX_MODE_MASK).toString(8)} (expected 0o700)`,
      });
    } else {
      checks.push({ id: label, status: 'pass', detail: `${dirPath} permissions OK` });
    }
  }

  try {
    const cfg = readHudConfigStrict(ctx);
    checks.push({
      id: 'hud-config',
      status: 'pass',
      detail: cfg.exists ? `${cfg.filePath} valid (preset=${cfg.config.preset})` : 'using built-in defaults',
    });
  } catch (err) {
    checks.push({
      id: 'hud-config',
      status: 'fail',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  const hooks = inspectCodexHooksStatus(ctx, cliScriptPath);
  if (!hooks.validJson) {
    checks.push({ id: 'hooks', status: 'fail', detail: hooks.parseError ?? 'invalid hooks JSON' });
  } else {
    checks.push({
      id: 'hooks',
      status: 'pass',
      detail:
        hooks.wiredEvents.length > 0
          ? `${hooks.wiredEvents.length} codex-hud hook event(s) wired (${hooks.foreignGroups} foreign group(s) preserved)`
          : `passive-only mode (optional hooks not wired; ${hooks.foreignGroups} foreign group(s))`,
    });
  }

  return checks;
}

export function runDoctorCommand(argv: readonly string[], ctx: RuntimeContext, cliScriptPath: string): number {
  const parsedRes = parseCommandArgs(DOCTOR_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(DOCTOR_SPEC));
    return 0;
  }

  const checks = runDoctorChecks(ctx, cliScriptPath);
  const hasFailure = checks.some((c) => c.status === 'fail');

  if (getBoolArg(parsed, 'json')) {
    ctx.stdout.write(`${JSON.stringify({ ok: !hasFailure, checks }, null, 2)}\n`);
    return hasFailure ? 1 : 0;
  }

  for (const item of checks) {
    const tag = item.status === 'pass' ? '[OK]  ' : item.status === 'warn' ? '[WARN]' : '[FAIL]';
    ctx.stdout.write(`${tag} ${item.id.padEnd(18)} ${item.detail}\n`);
  }
  return hasFailure ? 1 : 0;
}
