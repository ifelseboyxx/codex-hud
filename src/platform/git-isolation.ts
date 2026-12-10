import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isSameOrDescendantPath } from '../domain/path-policy.ts';
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE, readRegularBufferBoundedSync } from './atomic-fs.ts';
import { type RuntimeContext, resolveCodexHome } from './runtime-context.ts';
import {
  assertNotInsideCodexHome,
  isOutsideCodexHome,
  realpathExistingPrefixSync,
  resolveStepByStepPath,
} from './safe-path.ts';

const MAX_GIT_EXCLUDES_BYTES = 256 * 1024;

export type GitObjectFormat = 'sha1' | 'sha256';

export interface GitIsolation {
  readonly emptyWorktree: string;
  readonly repository: string;
  writeHead(oid: string | null, format: GitObjectFormat): void;
  writeInfoExclude(excludesPath: string, gitDir: string, commonDir: string): void;
  writeExcludesFile(excludesPath: string, gitDir: string, commonDir: string): string | null;
  isAllowedConfigOrigin(originFilePath: string): boolean;
  close(): void;
}

export function createGitIsolation(
  worktree: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform' | 'tmpdir'>,
): GitIsolation {
  const codexHome = resolveCodexHome(ctx);
  assertNotInsideCodexHome(ctx.tmpdir, codexHome, ctx.platform);
  if (
    isSameOrDescendantPath(realpathExistingPrefixSync(worktree), realpathExistingPrefixSync(ctx.tmpdir), ctx.platform)
  ) {
    throw new Error('Git isolation directory must be outside the worktree');
  }
  const root = mkdtempSync(path.join(ctx.tmpdir, 'codex-hud-git-'));
  const emptyWorktree = path.join(root, 'empty');
  const repository = path.join(root, 'repo');
  try {
    mkdirSync(emptyWorktree, { mode: PRIVATE_DIR_MODE });
    mkdirSync(repository, { mode: PRIVATE_DIR_MODE });
    mkdirSync(path.join(repository, 'refs'), { mode: PRIVATE_DIR_MODE });
    mkdirSync(path.join(repository, 'objects'), { mode: PRIVATE_DIR_MODE });
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  const copyBoundedExcludeFile = (
    srcPath: string,
    destName: string,
    options: { readonly skipEmpty: boolean; readonly checkRoots: readonly string[] },
  ): string | null => {
    try {
      const walked = resolveStepByStepPath(realpathExistingPrefixSync(worktree), srcPath, {
        codexHome,
        platform: ctx.platform,
        forbidSymlinkRoots: options.checkRoots,
        forbidLeafSymlink: true,
        forbidDirectParentSymlink: true,
      });
      if (walked.status !== 'exists' || walked.stat.isSymbolicLink() || !walked.stat.isFile()) return null;
      const content = readRegularBufferBoundedSync(walked.realPath, MAX_GIT_EXCLUDES_BYTES, {
        platform: ctx.platform,
      });
      if (content === null || (options.skipEmpty && content.length === 0)) return null;
      const infoDir = path.join(repository, 'info');
      mkdirSync(infoDir, { mode: PRIVATE_DIR_MODE, recursive: true });
      const target = path.join(infoDir, destName);
      writeFileSync(target, content, { mode: PRIVATE_FILE_MODE, flag: 'wx' });
      return target;
    } catch {
      return null;
    }
  };

  return {
    emptyWorktree,
    repository,
    writeHead(oid, format) {
      if (oid !== null && (oid.length !== (format === 'sha256' ? 64 : 40) || !/^[0-9a-f]+$/.test(oid))) {
        throw new Error('Invalid Git commit object ID');
      }
      const opts = { mode: PRIVATE_FILE_MODE, flag: 'wx' };
      const head = oid ?? 'ref: refs/heads/hud-unborn';
      writeFileSync(path.join(repository, 'HEAD'), `${head}\n`, opts);
      if (format === 'sha256') {
        writeFileSync(
          path.join(repository, 'config'),
          '[core]\nrepositoryFormatVersion = 1\n[extensions]\nobjectFormat = sha256\n',
          opts,
        );
      }
    },
    writeInfoExclude(excludesPath, gitDir, commonDir) {
      copyBoundedExcludeFile(excludesPath, 'exclude', {
        skipEmpty: true,
        checkRoots: [...new Set([worktree, gitDir, commonDir])],
      });
    },
    writeExcludesFile(excludesPath, gitDir, commonDir) {
      return copyBoundedExcludeFile(excludesPath, 'excludes', {
        skipEmpty: false,
        checkRoots: [...new Set([worktree, gitDir, commonDir])],
      });
    },
    isAllowedConfigOrigin(originFilePath) {
      const resolved = path.isAbsolute(originFilePath) ? originFilePath : path.resolve(worktree, originFilePath);
      return isOutsideCodexHome(resolved, codexHome, ctx.platform);
    },
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
