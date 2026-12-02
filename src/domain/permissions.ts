import { isPlainObject, nonEmptyStr, stripUnsafeKeys } from './guards.ts';
import type { HudSeverity } from './schema.ts';
import { truncatePlainChars } from './text.ts';

export const MAX_POLICY_LABEL_CHARS: number = 24;
const MAX_POLICY_JSON_BYTES = 64 * 1024;

export type PermissionModeId = 'yolo' | 'full-access' | 'auto-approve' | 'read-only';

export interface PolicyPair {
  readonly approvalPolicy: string | null;
  readonly sandboxPolicy: string | null;
}

export interface ResolvedPermissionsInfo {
  readonly mode: PermissionModeId;
  readonly label: string;
  readonly severity: HudSeverity;
}

export function mergePolicyPair(primary: PolicyPair, fallback: PolicyPair | null | undefined): PolicyPair {
  if (
    primary.approvalPolicy !== null ||
    primary.sandboxPolicy !== null ||
    fallback === null ||
    fallback === undefined
  ) {
    return primary;
  }
  return fallback;
}

function sanitizePolicyLabel(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const clean = truncatePlainChars(raw, MAX_POLICY_LABEL_CHARS);
  return clean.length > 0 ? clean : null;
}

function guardDisplayName(rawDisplayName: unknown, fallback: string): string {
  const clean = sanitizePolicyLabel(nonEmptyStr(rawDisplayName));
  if (clean === null) return fallback;
  return isUnrestrictedSandbox(clean.toLowerCase()) ? fallback : clean;
}

function parseJsonObjectIfEncoded(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || trimmed.length > MAX_POLICY_JSON_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const clean = stripUnsafeKeys(parsed);
    return isPlainObject(clean) ? clean : null;
  } catch {
    return null;
  }
}

function unwrapPolicyInput(raw: unknown): string | Record<string, unknown> | null {
  if (typeof raw === 'string') {
    const parsedObj = parseJsonObjectIfEncoded(raw);
    return parsedObj ?? raw;
  }
  if (isPlainObject(raw)) return raw;
  return null;
}

function hasWorkspaceWriteEntry(entries: readonly unknown[]): boolean {
  for (const item of entries) {
    if (!isPlainObject(item) || item.access !== 'write') continue;
    const pathSpec = isPlainObject(item.path) ? item.path : null;
    const specialVal = pathSpec !== null && isPlainObject(pathSpec.value) ? pathSpec.value : null;
    const kind = specialVal !== null ? nonEmptyStr(specialVal.kind) : undefined;
    if (kind === 'slash_tmp' || kind === 'tmpdir') continue;
    return true;
  }
  return false;
}

export function normalizeApprovalPolicy(raw: unknown): string | null {
  const input = unwrapPolicyInput(raw);
  if (input === null) return null;
  if (typeof input === 'string') return sanitizePolicyLabel(nonEmptyStr(input));
  const direct = nonEmptyStr(input.policy) ?? nonEmptyStr(input.type) ?? nonEmptyStr(input.mode);
  if (direct !== undefined) return sanitizePolicyLabel(direct);
  if (isPlainObject(input.granular)) return 'granular';
  return null;
}

export function normalizeSandboxPolicy(raw: unknown): string | null {
  const input = unwrapPolicyInput(raw);
  if (input === null) return null;
  if (typeof input === 'string') {
    const clean = sanitizePolicyLabel(nonEmptyStr(input));
    if (clean === null) return null;
    const low = clean.toLowerCase();
    if (low === 'disabled' || low === 'danger-full-access') return 'danger-full-access';
    if (low === 'read-only') return 'read-only';
    return clean;
  }

  const kind = sanitizePolicyLabel(nonEmptyStr(input.type) ?? nonEmptyStr(input.mode));
  const lowKind = kind?.toLowerCase();
  if (lowKind === 'disabled' || lowKind === 'danger-full-access') {
    return 'danger-full-access';
  }
  if (lowKind === 'read-only') {
    return 'read-only';
  }
  if (lowKind === 'managed') {
    const fsObj = isPlainObject(input.file_system) ? input.file_system : null;
    const fsType = fsObj !== null ? sanitizePolicyLabel(nonEmptyStr(fsObj.type))?.toLowerCase() : undefined;
    if (fsType === 'unrestricted') {
      return 'danger-full-access';
    }
    if (fsObj !== null && Array.isArray(fsObj.entries)) {
      return hasWorkspaceWriteEntry(fsObj.entries) ? 'workspace-write' : 'read-only';
    }
    return guardDisplayName(input.display_name, 'managed');
  }
  if (lowKind === 'external') {
    return guardDisplayName(input.display_name, 'external-sandbox');
  }
  if (kind !== null) {
    return isUnrestrictedSandbox(lowKind ?? '') ? 'danger-full-access' : kind;
  }
  return sanitizePolicyLabel(nonEmptyStr(input.display_name));
}

function isUnrestrictedSandbox(lowSandbox: string): boolean {
  return (
    lowSandbox === 'danger-full-access' ||
    lowSandbox === 'disabled' ||
    lowSandbox === 'full-access' ||
    lowSandbox === 'full access' ||
    lowSandbox === 'unrestricted'
  );
}

function isReadOnlySandbox(lowSandbox: string): boolean {
  return (
    lowSandbox === 'read-only' ||
    lowSandbox === 'read only' ||
    lowSandbox.startsWith('read-only ') ||
    lowSandbox.startsWith('read only ')
  );
}

export function resolvePermissionsInfo(
  approvalPolicy: string | null,
  sandboxPolicy: string | null,
): ResolvedPermissionsInfo | null {
  const lowApproval = approvalPolicy !== null ? approvalPolicy.trim().toLowerCase() : '';
  const lowSandbox = sandboxPolicy !== null ? sandboxPolicy.trim().toLowerCase() : '';
  const isNever = lowApproval === 'never';

  if (lowSandbox.length > 0 && isUnrestrictedSandbox(lowSandbox)) {
    if (isNever) {
      return { mode: 'yolo', label: '⏵⏵ YOLO', severity: 'danger' };
    }
    return { mode: 'full-access', label: '⏵ Full Access', severity: 'warning' };
  }

  if (lowSandbox.length > 0 && isReadOnlySandbox(lowSandbox)) {
    return { mode: 'read-only', label: 'Read Only', severity: 'info' };
  }

  if (isNever) {
    return { mode: 'auto-approve', label: '⏵ Auto-approve', severity: 'warning' };
  }

  return null;
}
