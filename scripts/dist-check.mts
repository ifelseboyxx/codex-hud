import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseSync } from 'oxc-parser';
import ts from 'typescript';

import { toPosixPath } from '../src/domain/path-policy.ts';
import { isMainEntry } from '../src/platform/main-entry.ts';
import { EXECUTABLE_DIST_FILES, EXPECTED_DIST_FILES } from './lib/dist-manifest.mts';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function verifyBundleZeroExternalDeps(distDir: string, relFile: string): string[] {
  const fullPath = path.join(distDir, relFile);
  const parsed = parseSync(fullPath, readFileSync(fullPath, 'utf8'));
  const errors: string[] = [];
  for (const err of parsed.errors) {
    errors.push(`dist/${relFile}: parse error: ${err.message}`);
  }
  for (const imp of parsed.module.staticImports) {
    const req = imp.moduleRequest.value;
    if (!req.startsWith('node:')) {
      errors.push(`dist/${relFile}: forbidden non-node external import '${req}' (DIST-01)`);
    }
  }
  return errors;
}

export function verifyDistDeclarations(distDir: string): string[] {
  const indexDts = path.join(distDir, 'index.d.mts');
  if (!existsSync(indexDts)) return ['dist/index.d.mts: missing declaration file'];

  const parsed = parseSync(indexDts, readFileSync(indexDts, 'utf8'));
  const errors: string[] = [];
  for (const err of parsed.errors) {
    errors.push(`dist/index.d.mts: syntax error: ${err.message}`);
  }
  for (const imp of parsed.module.staticImports) {
    if (imp.moduleRequest.value.startsWith('./') || imp.moduleRequest.value.startsWith('../')) {
      errors.push(`dist/index.d.mts: unbundled relative import '${imp.moduleRequest.value}'`);
    }
  }
  if (errors.length > 0) return errors;

  const consumerPath = path.join(distDir, '__dist_check_consumer__.mts');
  const consumerSource = [
    'import {',
    '  buildSnapshotViewModel,',
    '  CODEX_HUD_METADATA,',
    '  CODEX_HOME_DENYLIST,',
    '  createDefaultHudConfig,',
    '  createPreviewSessionState,',
    '  isSupportedNodeVersion,',
    '  NODE_RANGE_LABEL,',
    '  PREVIEW_FIXTURE_NOW_MS,',
    '  renderAnsiBar,',
    '  renderMcpUiTree,',
    '  renderTmuxBar,',
    '  resolveEffectiveConfig,',
    '  type CodexHudMetadata,',
    '  type SnapshotViewModel,',
    '  type UiTreeNode,',
    '} from "./index.mjs";',
    'const vm: SnapshotViewModel = buildSnapshotViewModel(createPreviewSessionState(), resolveEffectiveConfig(createDefaultHudConfig("full")), PREVIEW_FIXTURE_NOW_MS);',
    'const ui: UiTreeNode | null = renderMcpUiTree(vm);',
    'export const sdkSurface = [CODEX_HUD_METADATA, CODEX_HOME_DENYLIST, isSupportedNodeVersion, NODE_RANGE_LABEL, renderAnsiBar(vm), renderTmuxBar(vm), ui] as const;',
    'export type SdkMeta = CodexHudMetadata;',
    '',
  ].join('\n');

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    skipLibCheck: false,
    skipDefaultLibCheck: true,
    types: ['node'],
  };

  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const origGetSourceFile = baseHost.getSourceFile.bind(baseHost);
  const origFileExists = baseHost.fileExists.bind(baseHost);
  const origReadFile = baseHost.readFile.bind(baseHost);

  baseHost.fileExists = (fileName: string): boolean =>
    path.resolve(fileName) === consumerPath ? true : origFileExists(fileName);
  baseHost.readFile = (fileName: string): string | undefined =>
    path.resolve(fileName) === consumerPath ? consumerSource : origReadFile(fileName);
  baseHost.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) =>
    path.resolve(fileName) === consumerPath
      ? ts.createSourceFile(fileName, consumerSource, languageVersion, true)
      : origGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);

  const program = ts.createProgram([consumerPath, indexDts], compilerOptions, baseHost);
  const diagnostics: ts.Diagnostic[] = [...program.getOptionsDiagnostics()];
  for (const targetFile of [consumerPath, indexDts]) {
    const sf = program.getSourceFile(targetFile);
    if (!sf) continue;
    diagnostics.push(...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf));
  }

  return diagnostics.map((diag) => {
    const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
    if (diag.file && diag.start !== undefined) {
      const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
      return `dist declaration error (${path.basename(diag.file.fileName)}:${pos.line + 1}:${pos.character + 1}): ${msg}`;
    }
    return `dist declaration error: ${msg}`;
  });
}

export function runDistCheck(rootDir: string = DEFAULT_ROOT): string[] {
  const distDir = path.join(rootDir, 'dist');
  if (!existsSync(distDir)) {
    return [`missing dist directory: ${distDir} (run 'pnpm build')`];
  }
  const errors: string[] = [];
  const actualFiles: string[] = [];
  for (const entry of readdirSync(distDir, { withFileTypes: true })) {
    const rel = toPosixPath(entry.name);
    if (entry.isSymbolicLink() || entry.isDirectory() || !entry.isFile()) {
      errors.push(`dist/${rel}: unexpected non-regular entry (expected strictly ${EXPECTED_DIST_FILES.length} files)`);
      continue;
    }
    actualFiles.push(rel);
  }
  actualFiles.sort();

  const expectedSet = new Set(EXPECTED_DIST_FILES);
  const actualSet = new Set(actualFiles);
  for (const rel of EXPECTED_DIST_FILES) {
    if (!actualSet.has(rel)) errors.push(`dist/${rel}: missing expected artifact`);
  }
  for (const rel of actualFiles) {
    if (!expectedSet.has(rel)) errors.push(`dist/${rel}: unexpected extra artifact`);
    if (rel.endsWith('.mjs')) errors.push(...verifyBundleZeroExternalDeps(distDir, rel));
  }

  if (process.platform !== 'win32') {
    for (const binFile of EXECUTABLE_DIST_FILES) {
      const fullPath = path.join(distDir, binFile);
      if (!existsSync(fullPath)) continue;
      const mode = statSync(fullPath).mode & 0o777;
      if ((mode & 0o111) === 0) {
        errors.push(`dist/${binFile}: missing POSIX execute bit (mode 0o${mode.toString(8)}, expected 0o755)`);
      }
    }
  }

  errors.push(...verifyDistDeclarations(distDir));
  return errors;
}

if (isMainEntry(import.meta.url)) {
  const errors = runDistCheck(DEFAULT_ROOT);
  if (errors.length > 0) {
    process.stderr.write(`dist:check failed (${errors.length} issue(s)):\n`);
    for (const err of errors) process.stderr.write(`  - ${err}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`[OK] dist:check passed (${EXPECTED_DIST_FILES.length} standalone files verified)\n`);
  }
}
