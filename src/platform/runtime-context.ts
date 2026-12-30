import os from 'node:os';
import path from 'node:path';

import { nonEmptyStr } from '../domain/guards.ts';
import { expandHomePath } from '../domain/path-policy.ts';
import type { ResolvedColorMode } from '../domain/schema.ts';

export interface WritableTerminalStream {
  write(chunk: string): boolean;
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
}

export interface RuntimeContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
  readonly homedir: string;
  readonly tmpdir: string;
  readonly cwd: string;
  readonly pid: number;
  readonly nowMs: () => number;
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: WritableTerminalStream;
  readonly stderr: WritableTerminalStream;
}

export interface HudHomePaths {
  readonly configDir: string;
  readonly cacheDir: string;
}

export function getEnvValue(
  env: Readonly<Record<string, string | undefined>>,
  targetKey: string,
  platform: NodeJS.Platform,
): string | undefined {
  const direct = env[targetKey];
  if (direct !== undefined || platform !== 'win32') return direct;
  const target = targetKey.toUpperCase();
  for (const [key, val] of Object.entries(env)) {
    if (key.toUpperCase() === target) return val;
  }
  return undefined;
}

export function resolveEffectiveHome(
  env: Readonly<Record<string, string | undefined>>,
  fallbackHomedir: string,
  platform: NodeJS.Platform,
): string {
  const envHome = nonEmptyStr(getEnvValue(env, 'HOME', platform));
  if (envHome !== undefined) return envHome;
  if (platform === 'win32') {
    const userProfile = nonEmptyStr(getEnvValue(env, 'USERPROFILE', platform));
    if (userProfile !== undefined) return userProfile;
    const drive = nonEmptyStr(getEnvValue(env, 'HOMEDRIVE', platform));
    const homePath = nonEmptyStr(getEnvValue(env, 'HOMEPATH', platform));
    if (drive !== undefined && homePath !== undefined) return `${drive}${homePath}`;
  }
  return fallbackHomedir;
}

function resolveHomeDir(env: Readonly<Record<string, string | undefined>>, fallback: string): string {
  return nonEmptyStr(env.HOME) ?? nonEmptyStr(env.USERPROFILE) ?? fallback;
}

export function createRuntimeContext(overrides: Partial<RuntimeContext> = {}): RuntimeContext {
  const env = overrides.env ?? process.env;
  const platform = overrides.platform ?? process.platform;
  const fallbackHome = overrides.homedir ?? os.homedir();
  const homedir = overrides.homedir ?? resolveHomeDir(env, fallbackHome);
  return {
    env,
    platform,
    homedir,
    tmpdir: overrides.tmpdir ?? os.tmpdir(),
    cwd: overrides.cwd ?? process.cwd(),
    pid: overrides.pid ?? process.pid,
    nowMs: overrides.nowMs ?? Date.now,
    stdin: overrides.stdin ?? process.stdin,
    stdout: overrides.stdout ?? process.stdout,
    stderr: overrides.stderr ?? process.stderr,
  };
}

export function resolveCodexHome(ctx: Pick<RuntimeContext, 'env' | 'homedir'>): string {
  const override = nonEmptyStr(ctx.env.CODEX_HOME);
  if (override !== undefined) {
    if (override === '~') return ctx.homedir;
    if (override.startsWith('~/') || override.startsWith('~\\')) {
      return path.resolve(ctx.homedir, override.slice(2));
    }
    return path.resolve(override);
  }
  return path.join(ctx.homedir, '.codex');
}

export function resolveHudHome(ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>): HudHomePaths {
  if (ctx.platform === 'win32') {
    const appData = nonEmptyStr(ctx.env.APPDATA) ?? path.join(ctx.homedir, 'AppData', 'Roaming');
    const localAppData = nonEmptyStr(ctx.env.LOCALAPPDATA) ?? path.join(ctx.homedir, 'AppData', 'Local');
    return {
      configDir: path.join(path.resolve(appData), 'codex-hud'),
      cacheDir: path.join(path.resolve(localAppData), 'codex-hud'),
    };
  }
  const xdgConfig = nonEmptyStr(ctx.env.XDG_CONFIG_HOME) ?? path.join(ctx.homedir, '.config');
  const xdgCache = nonEmptyStr(ctx.env.XDG_CACHE_HOME) ?? path.join(ctx.homedir, '.cache');
  return {
    configDir: path.join(path.resolve(xdgConfig), 'codex-hud'),
    cacheDir: path.join(path.resolve(xdgCache), 'codex-hud'),
  };
}

export function resolveAgentProgressDir(ctx: Pick<RuntimeContext, 'env' | 'homedir'>): string {
  const override = nonEmptyStr(ctx.env.AGENT_PROGRESS_DIR);
  if (override !== undefined) return path.resolve(expandHomePath(override, ctx.homedir));
  const xdgState = nonEmptyStr(ctx.env.XDG_STATE_HOME) ?? path.join(ctx.homedir, '.local', 'state');
  return path.join(path.resolve(expandHomePath(xdgState, ctx.homedir)), 'agent-progress');
}

export function isColorDisabledByEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  if (env.NO_COLOR !== undefined) return true;
  if (env.TERM?.trim().toLowerCase() === 'dumb') return true;
  return false;
}

export function detectTerminalColorMode(env: Readonly<Record<string, string | undefined>>): ResolvedColorMode {
  if (isColorDisabledByEnv(env)) return 'none';
  const colorterm = env.COLORTERM?.trim().toLowerCase() ?? '';
  if (colorterm.includes('truecolor') || colorterm.includes('24bit')) return 'truecolor';
  return 'ansi16';
}

export function isSshEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    nonEmptyStr(env.SSH_CONNECTION) !== undefined ||
    nonEmptyStr(env.SSH_CLIENT) !== undefined ||
    nonEmptyStr(env.SSH_TTY) !== undefined
  );
}
