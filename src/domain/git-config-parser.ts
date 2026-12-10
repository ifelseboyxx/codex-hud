import { hasC0C1ControlChars } from './text.ts';

export interface ParsedGitConfigDirectives {
  readonly includeTargets: readonly string[];
  readonly worktreeValues: readonly string[];
  readonly hasSafeDirectory: boolean;
}

interface ValueAccumulator {
  out: string;
  pendingSpace: string;
  started: boolean;
}

function flushValueToken(acc: ValueAccumulator, text: string): void {
  if (acc.started && acc.pendingSpace.length > 0) {
    acc.out += acc.pendingSpace;
    acc.pendingSpace = '';
  }
  acc.started = true;
  if (text.length > 0) acc.out += text;
}

function readSectionHeader(
  text: string,
  start: number,
): { readonly section: string; readonly hasSubsection: boolean; readonly nextIndex: number } | null {
  let i = start + 1;
  let inQuotes = false;
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '\n' || ch === '\r') return null;
    if (ch === '\\' && inQuotes) {
      if (i + 1 >= text.length || text[i + 1] === '\n' || text[i + 1] === '\r') return null;
      i += 2;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      i += 1;
      continue;
    }
    if (ch === ']' && !inQuotes) {
      const inner = text.slice(start + 1, i).trim();
      const nameMatch = /^([A-Za-z0-9-]+)/.exec(inner);
      if (!nameMatch?.[1]) return null;
      const remainder = inner.slice(nameMatch[1].length).trim();
      return {
        section: nameMatch[1].toLowerCase(),
        hasSubsection: remainder.length > 0,
        nextIndex: i + 1,
      };
    }
    i += 1;
  }
  return null;
}

function consumeEscape(text: string, index: number, collectValue: boolean, acc: ValueAccumulator): number | null {
  if (index + 1 >= text.length) return null;
  const next = text[index + 1] ?? '';
  if (next === '\n') return index + 2;
  if (next === '\r' && text[index + 2] === '\n') return index + 3;
  if (next !== '\\' && next !== '"' && next !== 'n' && next !== 't' && next !== 'b') return null;
  if (collectValue) {
    if (next !== '\\' && next !== '"') return null;
    flushValueToken(acc, next);
  }
  return index + 2;
}

function parseLogicalConfigValue(
  text: string,
  startIndex: number,
  collectValue: boolean,
): { readonly value: string; readonly nextIndex: number } | null {
  let i = startIndex;
  let inQuotes = false;
  const acc: ValueAccumulator = { out: '', pendingSpace: '', started: false };

  while (i < text.length) {
    const ch = text[i] ?? '';
    if (ch === '\r') {
      if (text[i + 1] === '\n') {
        if (inQuotes) return null;
        i += 2;
        break;
      }
      if (collectValue) return null;
      i += 1;
      continue;
    }
    if (ch === '\n') {
      if (inQuotes) return null;
      i += 1;
      break;
    }
    if (ch === '\\') {
      const advanced = consumeEscape(text, i, collectValue, acc);
      if (advanced === null) return null;
      i = advanced;
      continue;
    }
    if (ch === '"') {
      if (collectValue) flushValueToken(acc, '');
      inQuotes = !inQuotes;
      i += 1;
      continue;
    }
    if (!inQuotes && (ch === '#' || ch === ';')) {
      while (i < text.length && text[i] !== '\n') i += 1;
      if (i < text.length && text[i] === '\n') i += 1;
      break;
    }
    if (collectValue) {
      if (!inQuotes && (ch === ' ' || ch === '\t')) {
        if (acc.started) acc.pendingSpace += ch;
      } else {
        flushValueToken(acc, ch);
      }
    }
    i += 1;
  }

  if (inQuotes) return null;
  if (collectValue && (acc.out.length === 0 || hasC0C1ControlChars(acc.out))) return null;
  return { value: acc.out, nextIndex: i };
}

export function extractGitConfigDirectives(rawText: string): ParsedGitConfigDirectives | null {
  const text = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  const includeTargets: string[] = [];
  const worktreeValues: string[] = [];
  let hasSafeDirectory = false;
  let section = '';
  let hasSubsection = false;
  let i = 0;

  while (i < text.length) {
    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r' || text[i] === '\n')) {
      i += 1;
    }
    if (i >= text.length) break;
    const ch = text[i] ?? '';
    if (ch === '#' || ch === ';') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '[') {
      const header = readSectionHeader(text, i);
      if (header === null) return null;
      section = header.section;
      hasSubsection = header.hasSubsection;
      i = header.nextIndex;
      continue;
    }
    const keyStart = i;
    if (!/[A-Za-z]/.test(ch)) return null;
    while (i < text.length && /[A-Za-z0-9-]/.test(text[i] ?? '')) i += 1;
    const key = text.slice(keyStart, i).toLowerCase();
    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i += 1;

    const isIncludePath = (section === 'include' || section === 'includeif') && key === 'path';
    const isCoreWorktree = section === 'core' && !hasSubsection && key === 'worktree';
    const isSafeDirectory = section === 'safe' && !hasSubsection && key === 'directory';
    const nextCh = i < text.length ? (text[i] ?? '') : '';

    if (nextCh === '' || nextCh === '\n' || nextCh === '#' || nextCh === ';') {
      if (isIncludePath || isCoreWorktree) return null;
      if (isSafeDirectory) hasSafeDirectory = true;
      if (nextCh === '#' || nextCh === ';') {
        while (i < text.length && text[i] !== '\n') i += 1;
      }
      if (i < text.length && text[i] === '\n') i += 1;
      continue;
    }
    if (nextCh !== '=') return null;
    const parsed = parseLogicalConfigValue(text, i + 1, isIncludePath || isCoreWorktree);
    if (parsed === null) return null;
    i = parsed.nextIndex;
    if (isIncludePath) includeTargets.push(parsed.value);
    else if (isCoreWorktree) worktreeValues.push(parsed.value);
    else if (isSafeDirectory) hasSafeDirectory = true;
  }

  return { includeTargets, worktreeValues, hasSafeDirectory };
}
