import assert from 'node:assert/strict';
import path from 'node:path';
import { it } from 'node:test';

import { createRuntimeContext, resolveEffectiveHome } from '../../platform/runtime-context.ts';
import { concatRawPath } from '../../platform/safe-path.ts';
import {
  buildGitCacheKey,
  buildIsolatedGitEnv,
  buildStrictComparisonEnv,
  needsGitPathExpansion,
  parseScopedGitConfig,
  resolveDefaultXdgIgnorePath,
  resolveExcludesPath,
} from '../git-env.ts';

void it('preserves mixed-case Windows env keys while using exact-case lookup on POSIX', () => {
  const winEnv = buildIsolatedGitEnv(
    {
      Path: 'C:\\Windows\\System32',
      UserProfile: 'C:\\Users\\alice',
      HomeDrive: 'C:',
      HomePath: '\\Users\\alice',
      Xdg_Config_Home: 'C:\\Users\\alice\\.config',
      git_config_global: '/custom/global',
      GIT_SSH_COMMAND: '/evil/ssh',
      GIT_CONFIG_PARAMETERS: "'core.bare=true'",
    },
    'win32',
  );
  assert.equal(winEnv.Path, 'C:\\Windows\\System32');
  assert.equal(winEnv.UserProfile, 'C:\\Users\\alice');
  assert.equal(winEnv.HomeDrive, 'C:');
  assert.equal(winEnv.HomePath, '\\Users\\alice');
  assert.equal(winEnv.Xdg_Config_Home, 'C:\\Users\\alice\\.config');
  assert.equal(winEnv.git_config_global, '/custom/global');
  assert.equal(winEnv.GIT_SSH_COMMAND, undefined);
  assert.equal(winEnv.GIT_CONFIG_PARAMETERS, undefined);

  const posixEnv = buildIsolatedGitEnv(
    {
      PATH: '/usr/bin',
      Path: '/wrong/case',
      git_config_global: '/wrong/case',
      GIT_CONFIG_GLOBAL: '/exact/global',
    },
    'darwin',
  );
  assert.equal(posixEnv.PATH, '/usr/bin');
  assert.equal(posixEnv.Path, undefined);
  assert.equal(posixEnv.git_config_global, undefined);
  assert.equal(posixEnv.GIT_CONFIG_GLOBAL, '/exact/global');
});

void it('strips preserved GIT_CONFIG_* keys and enforces null global/system config for strict comparison', () => {
  const isolated = buildIsolatedGitEnv(
    {
      PATH: '/usr/bin',
      git_config_global: '/custom/global',
      GIT_CONFIG_SYSTEM: '/custom/system',
      GIT_CONFIG_NOSYSTEM: '0',
    },
    'win32',
  );
  const strict = buildStrictComparisonEnv(isolated, 'win32');
  assert.equal(strict.git_config_global, undefined);
  assert.equal(strict.GIT_CONFIG_SYSTEM, undefined);
  assert.equal(strict.GIT_CONFIG_GLOBAL, 'NUL');
  assert.equal(strict.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(strict.PATH, '/usr/bin');
});

void it('differentiates git memory cache keys across config env vars and respects POSIX vs Windows casing', () => {
  const unsetKey = buildGitCacheKey('/repo', { HOME: '/h1' }, '/h1', 'darwin');
  const emptyKey = buildGitCacheKey('/repo', { HOME: '/h1', GIT_CONFIG_GLOBAL: '' }, '/h1', 'darwin');
  const customKey = buildGitCacheKey('/repo', { HOME: '/h1', GIT_CONFIG_GLOBAL: '/dev/null' }, '/h1', 'darwin');
  const xdgKey = buildGitCacheKey('/repo', { HOME: '/h1', XDG_CONFIG_HOME: '/xdg' }, '/h1', 'darwin');
  const posixLowerKey = buildGitCacheKey('/repo', { HOME: '/h1', git_config_global: '/dev/null' }, '/h1', 'darwin');
  const winLowerKey = buildGitCacheKey('/repo', { HOME: '/h1', git_config_global: '/dev/null' }, '/h1', 'win32');
  const winUpperKey = buildGitCacheKey('/repo', { HOME: '/h1', GIT_CONFIG_GLOBAL: '/dev/null' }, '/h1', 'win32');
  const altPathKey = buildGitCacheKey('/repo', { HOME: '/h1', PATH: '/opt/alt/bin' }, '/h1', 'darwin');
  const winProgDataKey = buildGitCacheKey(
    '/repo',
    { HOME: '/h1', GIT_CONFIG_GLOBAL: '/dev/null', PROGRAMDATA: 'C:\\ProgramData' },
    '/h1',
    'win32',
  );

  assert.notEqual(unsetKey, emptyKey);
  assert.notEqual(unsetKey, customKey);
  assert.notEqual(emptyKey, customKey);
  assert.notEqual(unsetKey, xdgKey);
  assert.notEqual(unsetKey, altPathKey);
  assert.notEqual(winUpperKey, winProgDataKey);
  assert.equal(posixLowerKey, unsetKey);
  assert.equal(winLowerKey, winUpperKey);
});

void it('deduplicates allowlisted config keys last-wins and blocks disallowed origin files', () => {
  const stdout = [
    'file:/home/alice/.gitconfig',
    'core.autocrlf\ntrue',
    'file:/repo/.git/config',
    'core.autocrlf\ninput',
    'file:/repo/.git/config',
    'core.excludesfile\n~/.gitignore_global',
    'file:/repo/.git/config',
    'core.fsmonitor\ntrue',
    '',
  ].join('\0');
  const parsed = parseScopedGitConfig(stdout, (origin) => !origin.includes('.codex'));
  assert.equal(parsed.blockedOrigin, false);
  assert.deepEqual(parsed.safeArgs, ['-c', 'core.autocrlf=input']);
  assert.equal(parsed.excludesFile, '~/.gitignore_global');

  const poisoned = ['file:/home/alice/.codex/config.toml', 'core.ignorecase\ntrue', ''].join('\0');
  const blocked = parseScopedGitConfig(poisoned, (origin) => !origin.includes('.codex'));
  assert.equal(blocked.blockedOrigin, true);
  assert.deepEqual(blocked.safeArgs, []);
  assert.equal(blocked.excludesFile, undefined);
});

void it('maps valueless implicit boolean config entries to true without accepting non-boolean valueless keys', () => {
  const stdout = [
    'file:/home/alice/.gitconfig',
    'core.ignorecase\nfalse',
    'file:/repo/.git/config',
    'core.ignorecase',
    'file:/repo/.git/config',
    'diff.renames',
    'file:/repo/.git/config',
    'diff.algorithm',
    '',
  ].join('\0');
  const parsed = parseScopedGitConfig(stdout);
  assert.equal(parsed.blockedOrigin, false);
  assert.deepEqual(parsed.safeArgs, ['-c', 'core.ignorecase=true', '-c', 'diff.renames=true']);
});

void it('detects ~user/ and %(prefix)/ values needing Git native path expansion', () => {
  assert.equal(needsGitPathExpansion('%(prefix)/etc/gitignore', 'darwin'), true);
  assert.equal(needsGitPathExpansion('~alice/.gitignore', 'darwin'), true);
  assert.equal(needsGitPathExpansion('~\\literal', 'darwin'), true);
  assert.equal(needsGitPathExpansion('~\\winhome', 'win32'), false);
  assert.equal(needsGitPathExpansion('~/.gitignore', 'darwin'), false);
  assert.equal(needsGitPathExpansion('relative/ignore', 'darwin'), false);
});

void it('preserves literal backslashes in concatRawPath on POSIX while treating them as separators on Windows', () => {
  assert.equal(concatRawPath('/repo', '\\leading-bs', 'darwin'), '/repo/\\leading-bs');
  assert.equal(concatRawPath('/repo\\', 'child', 'darwin'), '/repo\\/child');
  assert.equal(concatRawPath('C:\\repo\\', '\\child', 'win32'), 'C:\\repo\\child');
  assert.equal(concatRawPath('C:\\', '', 'win32'), 'C:\\');
});

void it('preserves POSIX USERPROFILE fallback in createRuntimeContext while isolating Git HOME lookup', () => {
  const env = { USERPROFILE: '/legacy/profile' };
  const ctx = createRuntimeContext({ env, platform: 'darwin' });
  assert.equal(ctx.homedir, '/legacy/profile');
  assert.equal(resolveEffectiveHome(env, '/os/home', 'darwin'), '/os/home');
  assert.equal(resolveEffectiveHome(env, 'C:\\fallback', 'win32'), '/legacy/profile');
});

void it('resolves ~/ excludes paths against effective HOME', () => {
  assert.equal(
    resolveExcludesPath(
      '~/.gitignore',
      '/repo',
      { HOME: '/home/bob', USERPROFILE: '/home/bob' },
      '/fallback',
      'darwin',
    ),
    path.posix.join('/home/bob', '.gitignore'),
  );
  assert.equal(
    resolveExcludesPath('~\\.gitignore', 'C:\\repo', { USERPROFILE: 'C:\\Users\\bob' }, 'C:\\fallback', 'win32'),
    path.win32.join('C:\\Users\\bob', '.gitignore'),
  );
});

void it('resolves default XDG ignore path from XDG_CONFIG_HOME or ~/.config fallback', () => {
  assert.equal(
    resolveDefaultXdgIgnorePath(
      { XDG_CONFIG_HOME: '/custom/xdg', HOME: '/home/bob', USERPROFILE: '/home/bob' },
      '/fallback',
      'darwin',
    ),
    path.posix.join('/custom/xdg', 'git', 'ignore'),
  );
  assert.equal(
    resolveDefaultXdgIgnorePath({ HOME: '/home/bob', USERPROFILE: '/home/bob' }, '/fallback', 'darwin'),
    path.posix.join('/home/bob', '.config', 'git', 'ignore'),
  );
  assert.equal(
    resolveDefaultXdgIgnorePath({ home: '/wrong/case', xdg_config_home: '/wrong/xdg' }, '/fallback', 'darwin'),
    path.posix.join('/fallback', '.config', 'git', 'ignore'),
  );
  assert.equal(
    resolveDefaultXdgIgnorePath(
      { home: 'C:\\Users\\bob', xdg_config_home: 'C:\\Users\\bob\\.xdg' },
      'C:\\fallback',
      'win32',
    ),
    path.win32.join('C:\\Users\\bob\\.xdg', 'git', 'ignore'),
  );
});
