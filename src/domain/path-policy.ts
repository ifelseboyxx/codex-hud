export const CODEX_HOME_READ_ALLOWLIST: readonly string[] = [
  'sessions/',
  'session_index.jsonl',
  'models_cache.json',
  'version.json',
  'state_*.sqlite',
];

export const CODEX_HOME_DENYLIST: readonly string[] = [
  'auth.json',
  'auth.json.lock',
  'auth.lock',
  'config.toml',
  'shell_snapshots',
  '.codex-global-state.json',
  'history.jsonl',
  'dictation-history',
  'transcription-history.jsonl',
  'memories',
  'memories_',
  'thread_history_',
  'logs_',
  'sqlite',
  'app-server-daemon',
  'app-server-control',
  'ipc',
  'mcp-oauth-locks',
  'browser',
  'computer-use',
  'generated_images',
  'log',
];

export const HUD_CONFIG_FILENAME: string = 'hud-config.json';
export const HUD_HOOKS_BACKUP_FILENAME: string = 'hooks-backup.json';
export const HUD_CONFIG_LOCK_FILENAME: string = 'hud-config.lock';
export const HUD_HOOKS_LOCK_FILENAME: string = 'hud-hooks.lock';

export const ROLLOUT_CACHE_PREFIX: string = 'rollout_';
export const HOOK_STATE_PREFIX: string = 'hook_';
export const SNAPSHOT_MD_PREFIX: string = 'snapshot_';

export const SAFE_POSIX_SHELL_PATH_RE: RegExp = /^[A-Za-z0-9._/@:+-]+$/;
export const SAFE_WIN_SHELL_PATH_RE: RegExp = /^[A-Za-z0-9._\\/:+-]+$/;

const ROLLOUT_REL_RE = /^sessions\/\d{4}\/\d{2}\/\d{2}\/rollout-[A-Za-z0-9._-]+\.jsonl$/;
const STATE_SQLITE_REL_RE = /^state_\d+\.sqlite$/;
const OWNED_CACHE_FILE_RE = /^(?:rollout|git|hook)_[0-9a-f]{8,64}\.json$|^snapshot_[A-Za-z0-9._-]{1,80}\.md$/;
const OWNED_TEMP_FILE_RE = /\.tmp\.\d+\.\d+\.[0-9a-f]{8,32}$/;

export function toPosixPath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function toComparePath(filePath: string, platform: string = 'posix'): string {
  const normalized = platform === 'win32' ? toPosixPath(filePath).toLowerCase() : filePath;
  const trimmed = normalized.replace(/\/+$/, '');
  return trimmed.length === 0 && normalized.startsWith('/') ? '/' : trimmed;
}

export function isSameOrDescendantPath(parentPath: string, targetPath: string, platform: string = 'posix'): boolean {
  const parent = toComparePath(parentPath, platform);
  const target = toComparePath(targetPath, platform);
  if (parent.length === 0 || target.length === 0) return false;
  if (target === parent) return true;
  if (parent === '/') return target.startsWith('/');
  return target.startsWith(`${parent}/`);
}

export function expandHomePath(rawPath: string, homeDir: string | undefined): string {
  if (!homeDir || homeDir.length === 0) return rawPath;
  if (rawPath === '~') return homeDir;
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    const cleanHome = homeDir.replace(/[/\\]+$/, '');
    return `${cleanHome}${rawPath.slice(1)}`;
  }
  return rawPath;
}

export function quotePosixSh(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isDeniedCodexRelativePath(relPosix: string): boolean {
  const clean = relPosix.replace(/^\/+/, '');
  if (clean.length === 0 || clean.includes('\0')) return true;
  const segments = clean.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return true;
  const first = segments[0] ?? '';
  if (first.endsWith('.config.toml') || clean.endsWith('.config.toml')) return true;
  for (const denied of CODEX_HOME_DENYLIST) {
    if (denied.endsWith('_')) {
      if (first.startsWith(denied)) return true;
    } else if (first === denied) {
      return true;
    }
  }
  return false;
}

export function isAllowedCodexRelativePath(
  relPosix: string,
  options: { readonly allowHooksJson?: boolean } = {},
): boolean {
  const clean = relPosix.replace(/^\/+/, '');
  if (isDeniedCodexRelativePath(clean)) return false;
  if (options.allowHooksJson === true && clean === 'hooks.json') return true;
  if (clean === 'session_index.jsonl' || clean === 'models_cache.json' || clean === 'version.json') return true;
  if (ROLLOUT_REL_RE.test(clean)) return true;
  if (STATE_SQLITE_REL_RE.test(clean)) return true;
  return false;
}

export function isOwnedHudCacheFilename(name: string): boolean {
  return OWNED_CACHE_FILE_RE.test(name) || OWNED_TEMP_FILE_RE.test(name);
}

export function isOwnedTempFilename(name: string): boolean {
  return OWNED_TEMP_FILE_RE.test(name);
}
