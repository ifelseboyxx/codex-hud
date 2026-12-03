import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isSameOrDescendantPath } from '../domain/path-policy.ts';
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-fs.ts';
import { type RuntimeContext, resolveCodexHome } from './runtime-context.ts';
import { assertNotInsideCodexHome, realpathExistingPrefixSync } from './safe-path.ts';

export type GitObjectFormat = 'sha1' | 'sha256';

export interface GitIsolation {
  readonly emptyWorktree: string;
  readonly repository: string;
  writeHead(oid: string | null, format: GitObjectFormat): void;
  close(): void;
}

export function createGitIsolation(
  worktree: string,
  ctx: Pick<RuntimeContext, 'env' | 'homedir' | 'platform' | 'tmpdir'>,
): GitIsolation {
  assertNotInsideCodexHome(ctx.tmpdir, resolveCodexHome(ctx), ctx.platform);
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
    close() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}
