import {
  expandHomePath,
  quotePosixSh,
  SAFE_POSIX_SHELL_PATH_RE,
  SAFE_WIN_SHELL_PATH_RE,
  toComparePath,
} from './path-policy.ts';
import { hasC0C1ControlChars } from './text.ts';

export const CODEX_HOOK_EVENTS = [
  'SessionStart',
  'PreToolUse',
  'PostToolUse',
  'PermissionRequest',
  'SubagentStart',
  'SubagentStop',
  'Stop',
  'Interrupt',
  'SessionEnd',
] as const;

export type CodexHookEventName = (typeof CODEX_HOOK_EVENTS)[number];

const HOOK_INGEST_SUBCOMMAND = 'hook-ingest';

const POSIX_UNQUOTED_SHELL_META_RE = /[;&|<>`$*?[\]\\\r\n]/;
const WIN_UNQUOTED_SHELL_META_RE = /[;&|<>`$*?[\]\r\n]/;
const POSIX_DOUBLE_QUOTED_META_RE = /[$`\\]/;
const WIN_DOUBLE_QUOTED_META_RE = /[%!]/;

interface ParsedShellToken {
  readonly token: string;
  readonly rest: string;
  readonly quoted: boolean;
}

export function formatHookCommand(
  cliScriptPath: string,
  platform: NodeJS.Platform,
  options?: { readonly useNode?: boolean },
): string {
  if (cliScriptPath.length === 0 || hasC0C1ControlChars(cliScriptPath)) {
    throw new Error('Invalid hook script path: path must not be empty or contain control characters.');
  }
  let formattedPath: string;
  if (platform === 'win32') {
    if (SAFE_WIN_SHELL_PATH_RE.test(cliScriptPath)) {
      formattedPath = cliScriptPath;
    } else if (cliScriptPath.includes('"') || cliScriptPath.includes('%') || cliScriptPath.includes('!')) {
      throw new Error(
        'Invalid Windows hook script path: path must not contain double quotes, percent signs, or exclamation marks.',
      );
    } else {
      formattedPath = `"${cliScriptPath}"`;
    }
  } else if (SAFE_POSIX_SHELL_PATH_RE.test(cliScriptPath)) {
    formattedPath = cliScriptPath;
  } else {
    formattedPath = quotePosixSh(cliScriptPath);
  }
  const prefix = options?.useNode !== false ? `node ${formattedPath}` : formattedPath;
  return `${prefix} ${HOOK_INGEST_SUBCOMMAND}`;
}

function parseSingleQuotedToken(s: string): ParsedShellToken | null {
  let token = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "'") {
      const closeIdx = s.indexOf("'", i + 1);
      if (closeIdx === -1) return null;
      token += s.slice(i + 1, closeIdx);
      i = closeIdx + 1;
      continue;
    }
    if (ch === '\\' && s[i + 1] === "'") {
      token += "'";
      i += 2;
      continue;
    }
    if (ch !== undefined && /\s/.test(ch)) break;
    return null;
  }
  return { token, rest: s.slice(i).trimStart(), quoted: true };
}

function parseShellToken(input: string, platform: NodeJS.Platform): ParsedShellToken | null {
  const s = input.trimStart();
  if (s.length === 0 || hasC0C1ControlChars(s)) return null;
  const quote = s[0];
  if (quote === "'") {
    if (platform === 'win32') return null;
    return parseSingleQuotedToken(s);
  }
  if (quote === '"') {
    const closeIdx = s.indexOf('"', 1);
    if (closeIdx === -1) return null;
    const after = s.slice(closeIdx + 1);
    if (after.length > 0 && !/^\s/.test(after)) return null;
    const token = s.slice(1, closeIdx);
    const metaRe = platform === 'win32' ? WIN_DOUBLE_QUOTED_META_RE : POSIX_DOUBLE_QUOTED_META_RE;
    if (metaRe.test(token)) return null;
    return { token, rest: after.trimStart(), quoted: true };
  }
  const spaceIdx = s.search(/\s/);
  if (spaceIdx === -1) return { token: s, rest: '', quoted: false };
  return { token: s.slice(0, spaceIdx), rest: s.slice(spaceIdx + 1).trimStart(), quoted: false };
}

function hasUnsafeUnquotedMeta(token: string, platform: NodeJS.Platform): boolean {
  const re = platform === 'win32' ? WIN_UNQUOTED_SHELL_META_RE : POSIX_UNQUOTED_SHELL_META_RE;
  return re.test(token) || token.includes('"') || token.includes("'");
}

function extractBaseExecutableName(raw: string): string {
  const slashIdx = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
  return (slashIdx >= 0 ? raw.slice(slashIdx + 1) : raw).toLowerCase();
}

export function unwrapHookCommandScriptPath(
  rawCmd: string,
  homeDir: string | undefined,
  platform: NodeJS.Platform,
): string | null {
  const trimmed = rawCmd.trim();
  if (trimmed.length === 0) return null;
  const first = parseShellToken(trimmed, platform);
  if (first === null || first.token.length === 0) return null;
  if (!first.quoted && hasUnsafeUnquotedMeta(first.token, platform)) return null;

  const exeName = extractBaseExecutableName(first.token);
  let scriptTok: ParsedShellToken;
  if (exeName === 'node' || exeName === 'node.exe') {
    if (first.rest.length === 0) return null;
    const next = parseShellToken(first.rest, platform);
    if (next === null || next.token.length === 0 || next.token.startsWith('-')) return null;
    if (!next.quoted && hasUnsafeUnquotedMeta(next.token, platform)) return null;
    scriptTok = next;
  } else {
    scriptTok = first;
  }

  const subcmd = parseShellToken(scriptTok.rest, platform);
  if (subcmd === null || subcmd.token !== HOOK_INGEST_SUBCOMMAND || subcmd.rest.length > 0) {
    return null;
  }
  return scriptTok.quoted ? scriptTok.token : expandHomePath(scriptTok.token, homeDir);
}

export interface HookOwnershipOptions {
  readonly homeDir?: string;
  readonly platform: NodeJS.Platform;
  readonly canonicalize?: (filePath: string) => string;
}

export function isOwnedHookCommand(rawCmd: unknown, ownedScriptPath: string, options: HookOwnershipOptions): boolean {
  if (typeof rawCmd !== 'string') return false;
  const unwrapped = unwrapHookCommandScriptPath(rawCmd, options.homeDir, options.platform);
  if (unwrapped === null) return false;
  const canonicalize = options.canonicalize ?? ((p: string): string => p);
  const targetA = toComparePath(canonicalize(unwrapped), options.platform);
  const targetB = toComparePath(canonicalize(expandHomePath(ownedScriptPath, options.homeDir)), options.platform);
  return targetA.length > 0 && targetA === targetB;
}
