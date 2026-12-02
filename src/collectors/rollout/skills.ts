import { isPlainObject, isSafeObjectKey } from '../../domain/guards.ts';

const SKILL_NAME_RE = /^[A-Za-z0-9._-]{1,48}$/;
const REDIRECT_OP_RE = /^(?:\d?&?>{1,2}\|?|\d?<{1,2})$/;
const INLINE_REDIRECT_RE = /(?:^|\d)(?:>>?|&>>?)/;
const SHELL_READ_COMMANDS: ReadonlySet<string> = new Set([
  'cat',
  'head',
  'tail',
  'sed',
  'nl',
  'bat',
  'batcat',
  'less',
  'more',
  'awk',
]);
const SCRIPT_FLAG_SET: ReadonlySet<string> = new Set(['-e', '-f', '--expression', '--file']);

interface ParsedShellSegment {
  readonly tokens: readonly string[];
  readonly chainedWithOr: boolean;
}

function extractSkillNameFromPath(rawPath: string): string | null {
  if (/[*?[\r\n]/.test(rawPath)) return null;
  const norm = rawPath.replace(/\\/g, '/');
  if (!norm.endsWith('/SKILL.md')) return null;
  const parts = norm.split('/');
  const parent = parts[parts.length - 2];
  if (!parent || parent === 'skills' || parent === '.' || parent === '..') return null;
  if (!isSafeObjectKey(parent)) return null;
  return SKILL_NAME_RE.test(parent) ? parent : null;
}

function scanShellSegments(cmd: string): ParsedShellSegment[] {
  const segments: ParsedShellSegment[] = [];
  let tokens: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  let inOrChain = false;

  const flushToken = (): void => {
    if (cur.length > 0) {
      tokens.push(cur);
      cur = '';
    }
  };
  const flushSegment = (nextIsOr: boolean): void => {
    flushToken();
    if (tokens.length > 0) {
      segments.push({ tokens, chainedWithOr: inOrChain || nextIsOr });
      tokens = [];
    }
    inOrChain = nextIsOr;
  };

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i]!;
    if (quote !== null) {
      if (quote === '"' && ch === '\\' && i + 1 < cmd.length) {
        cur += cmd[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < cmd.length) {
      cur += cmd[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      flushSegment(false);
      continue;
    }
    if (ch === '&' && cmd[i + 1] === '&') {
      flushSegment(false);
      i += 1;
      continue;
    }
    if (ch === '|') {
      if (cmd[i + 1] === '|') {
        flushSegment(true);
        i += 1;
      } else {
        flushSegment(false);
      }
      continue;
    }
    if (/\s/.test(ch)) {
      flushToken();
      continue;
    }
    cur += ch;
  }
  flushSegment(false);
  return segments;
}

function extractSkillsFromSegment(tokens: readonly string[], seen: Set<string>, maxSkills: number): void {
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) idx += 1;
  const rawCmd = tokens[idx];
  if (!rawCmd) return;
  const verb = rawCmd.replace(/\\/g, '/').split('/').pop() ?? '';

  let argStart = -1;
  if (verb === 'rtk' && tokens[idx + 1] === 'read') {
    argStart = idx + 2;
  } else if (SHELL_READ_COMMANDS.has(verb)) {
    argStart = idx + 1;
  }
  if (argStart < 0) return;

  const isScriptReader = verb === 'sed' || verb === 'awk';
  let sawScriptFlag = false;
  let consumedProgram = false;

  for (let i = argStart; i < tokens.length && seen.size < maxSkills; i += 1) {
    const tok = tokens[i]!;
    if (REDIRECT_OP_RE.test(tok)) {
      i += 1;
      continue;
    }
    if (INLINE_REDIRECT_RE.test(tok)) continue;
    if (isScriptReader && SCRIPT_FLAG_SET.has(tok)) {
      sawScriptFlag = true;
      i += 1;
      continue;
    }
    if (tok.startsWith('-')) continue;
    if (isScriptReader && !sawScriptFlag && !consumedProgram) {
      consumedProgram = true;
      continue;
    }
    const name = extractSkillNameFromPath(tok);
    if (name !== null) seen.add(name);
  }
}

export function extractImplicitSkillsFromParsedCmd(parsedCmd: unknown, maxSkills: number): string[] {
  if (!Array.isArray(parsedCmd) || maxSkills <= 0) return [];
  const seen = new Set<string>();

  for (const act of parsedCmd) {
    if (seen.size >= maxSkills) break;
    if (!isPlainObject(act)) continue;
    if (act.type === 'read' && typeof act.path === 'string') {
      const name = extractSkillNameFromPath(act.path);
      if (name !== null) seen.add(name);
    }
    if (typeof act.cmd !== 'string' || !act.cmd.includes('SKILL.md')) continue;
    for (const seg of scanShellSegments(act.cmd)) {
      if (seen.size >= maxSkills) break;
      if (seg.chainedWithOr) continue;
      extractSkillsFromSegment(seg.tokens, seen, maxSkills);
    }
  }
  return [...seen];
}

export function extractInjectedSkillName(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<skill>') || !trimmed.endsWith('</skill>')) return null;
  const m = /^<skill>\s*<name>([A-Za-z0-9._-]{1,48})<\/name>\s*<path>([^\r\n<>]+)<\/path>/.exec(trimmed);
  if (!m?.[1] || !m[2]) return null;
  const name = m[1];
  if (!isSafeObjectKey(name)) return null;
  return extractSkillNameFromPath(m[2].trim()) === name ? name : null;
}
