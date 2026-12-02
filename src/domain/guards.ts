export const NODE_RANGE_LABEL: string = '^22.20.0 || >=24.0.0';
export const CODEX_HUD_VERSION: string = '0.6.0';
export const MIN_MCP_BASELINE_SEMVER: readonly [number, number, number] = [0, 171, 0];
export const MIN_MCP_V2_SEMVER: readonly [number, number, number] = [0, 174, 0];

const NODE_LTS_MAJOR = 22;
const NODE_LTS_MIN_MINOR = 20;
const NODE_CURRENT_MIN_MAJOR = 24;

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeObjectKey(key: string): boolean {
  return key.length > 0 && !UNSAFE_OBJECT_KEYS.has(key);
}

export function isSupportedNodeVersion(version: string): boolean {
  const [rawMajor = 0, rawMinor = 0] = String(version)
    .split('.')
    .map((part) => Number.parseInt(part, 10));
  const major = Number.isFinite(rawMajor) ? rawMajor : 0;
  const minor = Number.isFinite(rawMinor) ? rawMinor : 0;
  return (major === NODE_LTS_MAJOR && minor >= NODE_LTS_MIN_MINOR) || major >= NODE_CURRENT_MIN_MAJOR;
}

export function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function parseIsoTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function getErrCode(err: unknown): string | undefined {
  return err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

export function stripUnsafeKeys(value: unknown, depth: number = 0): unknown {
  if (depth > 16 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUnsafeKeys(item, depth + 1));
  }
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    out[key] = stripUnsafeKeys(item, depth + 1);
  }
  return out;
}

export interface ParsedSemver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const match = SEMVER_RE.exec(raw.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? null,
  };
}

export function isSemverAtLeast(
  version: string | null | undefined,
  minMajor: number,
  minMinor: number,
  minPatch: number = 0,
): boolean {
  const parsed = parseSemver(version);
  if (parsed === null) return false;
  if (parsed.major !== minMajor) return parsed.major > minMajor;
  if (parsed.minor !== minMinor) return parsed.minor > minMinor;
  if (parsed.patch !== minPatch) return parsed.patch > minPatch;
  return parsed.prerelease === null;
}
