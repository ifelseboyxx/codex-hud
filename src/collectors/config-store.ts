import path from 'node:path';

import { createDefaultHudConfig, parseHudConfig } from '../domain/config.ts';
import { isFiniteNum, isPlainObject, nonEmptyStr } from '../domain/guards.ts';
import { HUD_CONFIG_FILENAME } from '../domain/path-policy.ts';
import type { HudConfig, PresetId } from '../domain/schema.ts';
import { truncatePlainChars } from '../domain/text.ts';
import {
  DEFAULT_MAX_REGULAR_JSON_BYTES,
  readJsonObjectWithHashSync,
  readRegularBufferBoundedSync,
  readRegularJsonBoundedSync,
} from '../platform/atomic-fs.ts';
import type { RuntimeContext } from '../platform/runtime-context.ts';
import { resolveCodexHome, resolveHudHome } from '../platform/runtime-context.ts';
import { resolveSafeCodexReadPath } from '../platform/safe-path.ts';

const MAX_MODELS_CACHE_BYTES = 2 * 1024 * 1024;
const MAX_SESSION_INDEX_BYTES = 4 * 1024 * 1024;

export interface StrictHudConfigResult {
  readonly filePath: string;
  readonly exists: boolean;
  readonly sha256: string | null;
  readonly rawOnDisk: Readonly<Record<string, unknown>> | null;
  readonly config: HudConfig;
}

export interface LenientHudConfigResult {
  readonly filePath: string;
  readonly exists: boolean;
  readonly config: HudConfig;
  readonly warnings: readonly string[];
}

export interface ModelCatalogInfo {
  readonly effectiveWindowBySlug: ReadonlyMap<string, number>;
  readonly serviceTierNames: ReadonlyMap<string, string>;
}

export function getHudConfigFilePath(ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>): string {
  return path.join(resolveHudHome(ctx).configDir, HUD_CONFIG_FILENAME);
}

export function readHudConfigLenient(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  options: { readonly defaultPreset?: PresetId } = {},
): LenientHudConfigResult {
  const filePath = getHudConfigFilePath(ctx);
  const raw = readRegularJsonBoundedSync(filePath, DEFAULT_MAX_REGULAR_JSON_BYTES, { platform: ctx.platform });
  if (raw === null) {
    return {
      filePath,
      exists: false,
      config: createDefaultHudConfig(options.defaultPreset ?? 'full'),
      warnings: [],
    };
  }
  const parsed = parseHudConfig(raw, { strict: false, defaultPreset: options.defaultPreset });
  return {
    filePath,
    exists: true,
    config: parsed.config,
    warnings: parsed.warnings,
  };
}

export function readHudConfigStrict(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  options: { readonly defaultPreset?: PresetId } = {},
): StrictHudConfigResult {
  const filePath = getHudConfigFilePath(ctx);
  const loaded = readJsonObjectWithHashSync(filePath, true, DEFAULT_MAX_REGULAR_JSON_BYTES);
  if (loaded === null) {
    return {
      filePath,
      exists: false,
      sha256: null,
      rawOnDisk: null,
      config: createDefaultHudConfig(options.defaultPreset ?? 'full'),
    };
  }
  const parsed = parseHudConfig(loaded.raw, { strict: true, defaultPreset: options.defaultPreset });
  return {
    filePath,
    exists: true,
    sha256: loaded.sha256,
    rawOnDisk: loaded.raw,
    config: parsed.config,
  };
}

export function readCodexModelsCatalog(ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>): ModelCatalogInfo {
  const effectiveWindowBySlug = new Map<string, number>();
  const serviceTierNames = new Map<string, string>([['priority', 'Fast']]);
  const codexHome = resolveCodexHome(ctx);
  const safePath = resolveSafeCodexReadPath(codexHome, 'models_cache.json', { platform: ctx.platform });
  if (safePath === null) return { effectiveWindowBySlug, serviceTierNames };

  const raw = readRegularJsonBoundedSync(safePath, MAX_MODELS_CACHE_BYTES, { platform: ctx.platform });
  if (raw === null || !Array.isArray(raw.models)) return { effectiveWindowBySlug, serviceTierNames };

  for (const item of raw.models) {
    if (!isPlainObject(item)) continue;
    const slug = nonEmptyStr(item.slug);
    if (slug !== undefined && isFiniteNum(item.context_window) && item.context_window > 0) {
      const pct = isFiniteNum(item.effective_context_window_percent) ? item.effective_context_window_percent : 95;
      effectiveWindowBySlug.set(slug, Math.round((item.context_window * pct) / 100));
    }
    if (Array.isArray(item.service_tiers)) {
      for (const tier of item.service_tiers) {
        if (isPlainObject(tier)) {
          const id = nonEmptyStr(tier.id);
          const name = nonEmptyStr(tier.name);
          if (id !== undefined && name !== undefined) {
            serviceTierNames.set(id, truncatePlainChars(name, 20));
          }
        }
      }
    }
  }
  return { effectiveWindowBySlug, serviceTierNames };
}

export function readCodexSessionIndexTitles(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  const codexHome = resolveCodexHome(ctx);
  const safePath = resolveSafeCodexReadPath(codexHome, 'session_index.jsonl', { platform: ctx.platform });
  if (safePath === null) return titles;

  const buf = readRegularBufferBoundedSync(safePath, MAX_SESSION_INDEX_BYTES, { platform: ctx.platform });
  if (buf === null) return titles;
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isPlainObject(parsed)) continue;
      const id = nonEmptyStr(parsed.id);
      const name = nonEmptyStr(parsed.thread_name);
      if (id !== undefined && name !== undefined) {
        titles.set(id, truncatePlainChars(name, 80));
      }
    } catch {
      // Skip malformed line.
    }
  }
  return titles;
}
