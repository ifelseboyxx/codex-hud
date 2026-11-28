import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODEX_HUD_VERSION, NODE_RANGE_LABEL } from '../src/domain/guards.ts';
import { isMainEntry } from '../src/platform/main-entry.ts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIN_RELEASE_AGE_MINUTES = 1440;
const FORBIDDEN_ENV_VAR_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|AUTH|COOKIE)/i;

function isSafeRelativePluginPath(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.startsWith('./')) return false;
  if (raw.includes('..') || raw.includes('\\')) return false;
  return true;
}

function readJsonStrict(absPath: string, label: string, errors: string[]): Record<string, unknown> | null {
  if (!existsSync(absPath)) {
    errors.push(`${label}: missing required file`);
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(absPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      errors.push(`${label}: must be a JSON object`);
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    errors.push(`${label}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
    return null;
  }
}

function validateWorkspaceSupplyChain(rootDir: string, errors: string[]): void {
  const wsPath = path.join(rootDir, 'pnpm-workspace.yaml');
  if (!existsSync(wsPath)) {
    errors.push('pnpm-workspace.yaml: missing supply-chain policy file (PKG-01)');
    return;
  }
  const text = readFileSync(wsPath, 'utf8');
  const ageMatch = text.match(/^\s*minimumReleaseAge\s*:\s*(\d+)\s*$/m);
  const ageVal = ageMatch?.[1] ? Number.parseInt(ageMatch[1], 10) : 0;
  if (!Number.isFinite(ageVal) || ageVal < MIN_RELEASE_AGE_MINUTES) {
    errors.push(`pnpm-workspace.yaml: minimumReleaseAge must be >= ${MIN_RELEASE_AGE_MINUTES} (PKG-01)`);
  }
  if (!/^\s*blockExoticSubdeps\s*:\s*true\s*$/m.test(text)) {
    errors.push('pnpm-workspace.yaml: blockExoticSubdeps must be true (PKG-01)');
  }
  if (!/^\s*allowBuilds\s*:/m.test(text)) {
    errors.push('pnpm-workspace.yaml: allowBuilds policy must be explicitly declared (PKG-01)');
  }
}

function validateCodexPluginManifests(rootDir: string, pkgVersion: string, errors: string[]): void {
  const pluginJson = readJsonStrict(
    path.join(rootDir, '.codex-plugin/plugin.json'),
    '.codex-plugin/plugin.json',
    errors,
  );
  if (pluginJson) {
    if (pluginJson.version !== pkgVersion) {
      errors.push(
        `.codex-plugin/plugin.json: version '${String(pluginJson.version)}' must match package.json '${pkgVersion}'`,
      );
    }
    for (const key of ['skills', 'mcpServers'] as const) {
      const val = pluginJson[key];
      if (!isSafeRelativePluginPath(val)) {
        errors.push(`.codex-plugin/plugin.json: '${key}' must be a './'-relative path without '..'`);
      } else if (!existsSync(path.join(rootDir, val))) {
        errors.push(`.codex-plugin/plugin.json: '${key}' target '${val}' does not exist`);
      }
    }
  }

  const mktJson = readJsonStrict(
    path.join(rootDir, '.agents/plugins/marketplace.json'),
    '.agents/plugins/marketplace.json',
    errors,
  );
  if (mktJson) {
    const plugins = Array.isArray(mktJson.plugins) ? mktJson.plugins : [];
    if (plugins.length === 0) {
      errors.push('.agents/plugins/marketplace.json: must list at least one plugin');
    }
    for (const item of plugins) {
      const src =
        typeof item === 'object' && item !== null ? (item as { source?: { path?: unknown } }).source : undefined;
      if (!isSafeRelativePluginPath(src?.path)) {
        errors.push(".agents/plugins/marketplace.json: plugin source.path must be './'-relative without '..'");
      }
    }
  }

  const mcpJson = readJsonStrict(path.join(rootDir, '.mcp.json'), '.mcp.json', errors);
  if (mcpJson) {
    const servers = mcpJson.mcpServers;
    if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) {
      errors.push('.mcp.json: missing mcpServers object');
    } else {
      for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
        const srv = raw as Record<string, unknown>;
        if (srv.cwd !== '.') {
          errors.push(`.mcp.json: server '${name}' cwd must be '.'`);
        }
        const args = Array.isArray(srv.args) ? srv.args : [];
        for (const arg of args) {
          if (typeof arg === 'string' && arg.includes('..')) {
            errors.push(`.mcp.json: server '${name}' arg '${arg}' must not traverse parent directories`);
          }
        }
        const envVars = Array.isArray(srv.env_vars) ? srv.env_vars : [];
        for (const v of envVars) {
          if (typeof v === 'string' && FORBIDDEN_ENV_VAR_RE.test(v)) {
            errors.push(`.mcp.json: server '${name}' env_vars may not forward secret-like variable '${v}'`);
          }
        }
      }
    }
  }
}

export function validatePackageHygiene(rootDir: string = DEFAULT_ROOT): string[] {
  const errors: string[] = [];
  const pkg = readJsonStrict(path.join(rootDir, 'package.json'), 'package.json', errors);
  if (pkg) {
    if (pkg.type !== 'module') errors.push("package.json: type must be 'module' (PKG-01)");
    const deps = pkg.dependencies;
    if (deps !== undefined && (typeof deps !== 'object' || deps === null || Object.keys(deps).length > 0)) {
      errors.push('package.json: runtime dependencies must be empty (zero external runtime deps, PKG-01)');
    }
    const optDeps = pkg.optionalDependencies;
    if (optDeps !== undefined && (typeof optDeps !== 'object' || optDeps === null || Object.keys(optDeps).length > 0)) {
      errors.push('package.json: optionalDependencies must be empty (PKG-01)');
    }
    const engines = pkg.engines as { node?: unknown } | undefined;
    if (engines?.node !== NODE_RANGE_LABEL) {
      errors.push(
        `package.json: engines.node ('${String(engines?.node)}') must match NODE_RANGE_LABEL ('${NODE_RANGE_LABEL}') (PKG-01)`,
      );
    }
    const scripts = pkg.scripts as Record<string, unknown> | undefined;
    if (typeof scripts?.preinstall === 'string' && scripts.preinstall.includes('scripts/')) {
      errors.push('package.json: preinstall must not invoke repo-only scripts/ (breaks published npm install, PKG-01)');
    }
    if (typeof pkg.version === 'string') {
      if (pkg.version !== CODEX_HUD_VERSION) {
        errors.push(
          `package.json: version '${pkg.version}' must match CODEX_HUD_VERSION '${CODEX_HUD_VERSION}' (PKG-01)`,
        );
      }
      validateCodexPluginManifests(rootDir, pkg.version, errors);
    }
  }

  validateWorkspaceSupplyChain(rootDir, errors);

  if (existsSync(path.join(rootDir, '.git'))) {
    const res = spawnSync('git', ['ls-files', '--', 'dist/'], { cwd: rootDir, encoding: 'utf8', windowsHide: true });
    if (!res.error && res.status === 0 && (res.stdout ?? '').trim().length > 0) {
      errors.push('dist/ must not be tracked in Git on main (ADR-0001, PKG-01)');
    }
  }
  return errors;
}

if (isMainEntry(import.meta.url)) {
  const errors = validatePackageHygiene(DEFAULT_ROOT);
  if (errors.length > 0) {
    for (const err of errors) console.error(`[FAIL] package-hygiene: ${err}`);
    process.exit(1);
  }
  console.log('[OK] 包卫生与插件清单校验通过');
}
