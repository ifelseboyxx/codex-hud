import { parseArgs } from 'node:util';

export interface CommandOptionSpec {
  readonly type: 'boolean' | 'string';
  readonly short?: string;
  readonly multiple?: boolean;
  readonly description: string;
  readonly valueLabel?: string;
}

export interface CommandArgSpec {
  readonly name: string;
  readonly summary: string;
  readonly usage?: string;
  readonly allowPositionals?: boolean;
  readonly options: Readonly<Record<string, CommandOptionSpec>>;
}

export interface ParsedCommandArgs {
  readonly values: Readonly<Record<string, string | boolean | Array<string | boolean> | undefined>>;
  readonly positionals: readonly string[];
  readonly helpRequested: boolean;
}

export function formatCommandHelp(spec: CommandArgSpec): string {
  const lines: string[] = [];
  lines.push(`codex-hud ${spec.name} - ${spec.summary}`);
  lines.push('');
  lines.push(`Usage: ${spec.usage ?? `codex-hud ${spec.name} [options]`}`);
  const entries = Object.entries(spec.options);
  lines.push('');
  lines.push('Options:');
  for (const [longName, opt] of entries) {
    const shortPart = opt.short ? `-${opt.short}, ` : '    ';
    const valPart = opt.type === 'string' ? ` <${opt.valueLabel ?? 'value'}>` : '';
    const flag = `${shortPart}--${longName}${valPart}`;
    lines.push(`  ${flag.padEnd(28)} ${opt.description}`);
  }
  lines.push(`  ${'-h, --help'.padEnd(28)} Show this help message`);
  return `${lines.join('\n')}\n`;
}

export function parseCommandArgs(
  spec: CommandArgSpec,
  argv: readonly string[],
): { readonly ok: true; readonly parsed: ParsedCommandArgs } | { readonly ok: false; readonly error: string } {
  const nodeOptions: Record<string, { type: 'boolean' | 'string'; short?: string; multiple?: boolean }> = {
    help: { type: 'boolean', short: 'h' },
  };
  for (const [key, opt] of Object.entries(spec.options)) {
    nodeOptions[key] = {
      type: opt.type,
      ...(opt.short !== undefined ? { short: opt.short } : {}),
      ...(opt.multiple === true ? { multiple: true } : {}),
    };
  }
  try {
    const res = parseArgs({
      args: [...argv],
      options: nodeOptions,
      strict: true,
      allowPositionals: spec.allowPositionals === true,
    });
    return {
      ok: true,
      parsed: {
        values: res.values as Record<string, string | boolean | Array<string | boolean> | undefined>,
        positionals: res.positionals,
        helpRequested: res.values.help === true,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function getStringArg(parsed: ParsedCommandArgs, key: string): string | undefined {
  const val = parsed.values[key];
  return typeof val === 'string' ? val : undefined;
}

export function getStringListArg(parsed: ParsedCommandArgs, key: string): string[] {
  const val = parsed.values[key];
  if (typeof val === 'string') return [val];
  if (Array.isArray(val)) return val.filter((item): item is string => typeof item === 'string');
  return [];
}

export function getBoolArg(parsed: ParsedCommandArgs, key: string): boolean {
  return parsed.values[key] === true;
}

export function parseIntRangeArg(
  raw: string | undefined,
  flagName: string,
  min: number,
  max: number,
): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false; readonly error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `Invalid --${flagName} '${raw}': expected integer in [${min}, ${max}]` };
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return { ok: false, error: `Invalid --${flagName} '${raw}': expected integer in [${min}, ${max}]` };
  }
  return { ok: true, value: num };
}
