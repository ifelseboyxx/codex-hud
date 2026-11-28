import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build as viteBuild, type LogLevel } from 'vite';

import { getErrCode } from '../src/domain/guards.ts';
import { isMainEntry } from '../src/platform/main-entry.ts';
import { createViteBuildConfig, STANDALONE_ENTRY_INPUTS } from '../vite.config.ts';
import { EXECUTABLE_DIST_FILES } from './lib/dist-manifest.mts';

const DEFAULT_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXECUTABLE_SET: ReadonlySet<string> = new Set(EXECUTABLE_DIST_FILES);

export interface BuildOptions {
  readonly rootDir?: string;
  readonly outDir?: string;
  readonly logLevel?: LogLevel;
}

export async function runBuild(options: BuildOptions = {}): Promise<string[]> {
  const rootDir = path.resolve(options.rootDir ?? DEFAULT_ROOT_DIR);
  const outDir = path.resolve(options.outDir ?? path.join(rootDir, 'dist'));
  const stagingParent = path.dirname(outDir);
  const stagingDir = path.join(
    stagingParent,
    `.codex-hud-staging-${process.pid}-${Date.now()}-${randomBytes(6).toString('hex')}`,
  );

  mkdirSync(stagingDir, { recursive: true });
  try {
    const entries = Object.entries(STANDALONE_ENTRY_INPUTS);
    await Promise.all(
      entries.map(([name, entryPath]) =>
        viteBuild(
          createViteBuildConfig({
            rootDir,
            outDir: stagingDir,
            input: { [name]: entryPath },
            emitDts: name === 'index',
            codeSplitting: false,
            logLevel: options.logLevel ?? 'silent',
          }),
        ),
      ),
    );

    mkdirSync(outDir, { recursive: true });
    const stagedFiles = readdirSync(stagingDir).sort();
    for (const fileName of stagedFiles) {
      const srcPath = path.join(stagingDir, fileName);
      const dstPath = path.join(outDir, fileName);
      try {
        renameSync(srcPath, dstPath);
      } catch (err) {
        if (getErrCode(err) !== 'EXDEV') throw err;
        const localTmp = `${dstPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
        copyFileSync(srcPath, localTmp);
        renameSync(localTmp, dstPath);
      }
      if (process.platform !== 'win32' && EXECUTABLE_SET.has(fileName)) {
        const mode = statSync(dstPath).mode & 0o777;
        if ((mode & 0o111) === 0) chmodSync(dstPath, 0o755);
      }
    }

    const expectedSet = new Set(stagedFiles);
    for (const existing of readdirSync(outDir)) {
      if (!expectedSet.has(existing)) {
        rmSync(path.join(outDir, existing), { recursive: true, force: true });
      }
    }
    return stagedFiles;
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

if (isMainEntry(import.meta.url)) {
  void runBuild().then(
    () => undefined,
    (err: unknown) => {
      process.stderr.write(`Build failed: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
