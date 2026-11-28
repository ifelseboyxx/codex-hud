import { chmodSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { minifySync } from 'oxc-minify';
import { parseSync } from 'oxc-parser';
import { isolatedDeclaration } from 'oxc-transform';
import type { Plugin, ResolvedConfig } from 'vite';

import { EXECUTABLE_DIST_FILES } from './lib/dist-manifest.mts';

const SHEBANG_RE = /^(#![^\r\n]*)\r?\n/;
const EXECUTABLE_BINS: ReadonlySet<string> = new Set(EXECUTABLE_DIST_FILES);

function extractShebangFromFile(filePath: string | null | undefined): string {
  if (!filePath || !existsSync(filePath)) return '';
  try {
    const content = readFileSync(filePath, 'utf8');
    return content.match(SHEBANG_RE)?.[1] ?? '';
  } catch {
    return '';
  }
}

function formatOxcErrors(label: string, errors: Array<{ message: string; codeframe: string | null }>): string {
  return errors.map((err) => `${label}: ${err.codeframe ?? err.message}`).join('\n');
}

async function runIsolatedDeclaration(rootDir: string, relSource: string): Promise<string> {
  const fullPath = path.join(rootDir, relSource);
  const sourceText = readFileSync(fullPath, 'utf8');
  const result = await isolatedDeclaration(relSource, sourceText);
  if (result.errors.length > 0) {
    throw new Error(formatOxcErrors(`isolatedDeclaration(${relSource})`, result.errors));
  }
  return result.code;
}

function stripRelativeModuleStatements(dtsCode: string): string {
  const parsed = parseSync('index.d.mts', dtsCode);
  const ranges: Array<readonly [number, number]> = [];
  for (const stmt of parsed.program.body) {
    const isRelEdge =
      (stmt.type === 'ImportDeclaration' ||
        stmt.type === 'ExportAllDeclaration' ||
        (stmt.type === 'ExportNamedDeclaration' && stmt.source !== null)) &&
      typeof stmt.source?.value === 'string' &&
      (stmt.source.value.startsWith('./') || stmt.source.value.startsWith('../'));
    if (isRelEdge) ranges.push([stmt.start, stmt.end]);
  }
  if (ranges.length === 0) return dtsCode.trim();
  let out = '';
  let cursor = 0;
  for (const [start, end] of ranges) {
    out += dtsCode.slice(cursor, start);
    cursor = end;
  }
  out += dtsCode.slice(cursor);
  return out.replace(/^\s*\n+/g, '').trim();
}

function extractMatchingDeclarations(targetDts: string, wantedNames: ReadonlySet<string> | null): string[] {
  const parsed = parseSync('target.d.mts', targetDts);
  const out: string[] = [];
  for (const stmt of parsed.program.body) {
    if (stmt.type !== 'ExportNamedDeclaration' || !stmt.declaration) continue;
    const decl = stmt.declaration;
    let names: string[] = [];
    if (
      (decl.type === 'TSDeclareFunction' ||
        decl.type === 'TSInterfaceDeclaration' ||
        decl.type === 'TSTypeAliasDeclaration') &&
      decl.id?.type === 'Identifier'
    ) {
      names = [decl.id.name];
    } else if (decl.type === 'VariableDeclaration') {
      names = decl.declarations.map((d) => (d.id.type === 'Identifier' ? d.id.name : '')).filter((n) => n.length > 0);
    }
    if (wantedNames === null || names.some((n) => wantedNames.has(n))) {
      out.push(targetDts.slice(stmt.start, stmt.end).trim());
    }
  }
  return out;
}

async function emitBundledIndexDts(rootDir: string): Promise<string> {
  const indexRel = 'src/index.ts';
  const indexSource = readFileSync(path.join(rootDir, indexRel), 'utf8');
  const parsedIndex = parseSync(indexRel, indexSource);
  if (parsedIndex.errors.length > 0) {
    throw new Error(`parseSync(${indexRel}) failed: ${parsedIndex.errors.map((e) => e.message).join('; ')}`);
  }

  const wantedByTarget = new Map<string, Set<string> | null>();
  for (const exp of parsedIndex.module.staticExports) {
    for (const entry of exp.entries) {
      const req = entry.moduleRequest?.value;
      if (!req || (!req.startsWith('./') && !req.startsWith('../'))) continue;
      const targetRel = path.posix.normalize(path.posix.join('src', req));
      if (entry.importName.kind === 'All' || entry.importName.kind === 'AllButDefault') {
        wantedByTarget.set(targetRel, null);
        continue;
      }
      const localName = entry.localName.name ?? entry.exportName.name;
      if (!localName) continue;
      const existing = wantedByTarget.get(targetRel);
      if (existing === null) continue;
      const set = existing ?? new Set<string>();
      set.add(localName);
      wantedByTarget.set(targetRel, set);
    }
  }

  const parts: string[] = [];
  for (const [targetRel, wanted] of [...wantedByTarget.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const targetDts = await runIsolatedDeclaration(rootDir, targetRel);
    parts.push(...extractMatchingDeclarations(targetDts, wanted));
  }

  const rootDts = await runIsolatedDeclaration(rootDir, indexRel);
  const cleanedRoot = stripRelativeModuleStatements(rootDts);
  if (cleanedRoot.length > 0) parts.push(cleanedRoot);
  return `${parts.filter((part) => part.length > 0).join('\n\n')}\n`;
}

export interface OxcBuildPluginOptions {
  readonly emitDts?: boolean;
}

export function oxcIsolatedDtsAndMinifyPlugin(options: OxcBuildPluginOptions = {}): Plugin {
  const shouldEmitDts = options.emitDts ?? true;
  let rootDir = process.cwd();
  let outDir = path.resolve(rootDir, 'dist');

  return {
    name: 'oxc-isolated-dts-and-minify',
    apply: 'build',
    configResolved(config: ResolvedConfig): void {
      rootDir = config.root;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async generateBundle(_options, bundle): Promise<void> {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk' || !fileName.endsWith('.mjs')) continue;

        const codeShebang = item.code.match(SHEBANG_RE)?.[1] ?? '';
        const sourceShebang = item.isEntry ? extractShebangFromFile(item.facadeModuleId) : '';
        const shebang = codeShebang.length > 0 ? codeShebang : sourceShebang;
        const body = item.code.replace(SHEBANG_RE, '');

        const minified = minifySync(fileName, body, { compress: true, mangle: false });
        if (minified.errors.length > 0) {
          throw new Error(formatOxcErrors(`oxc-minify(${fileName})`, minified.errors));
        }
        const cleaned = minified.code.replace(SHEBANG_RE, '');
        item.code = shebang ? `${shebang}\n${cleaned}` : cleaned;
      }

      if (shouldEmitDts && existsSync(path.join(rootDir, 'src/index.ts'))) {
        this.emitFile({
          type: 'asset',
          fileName: 'index.d.mts',
          source: await emitBundledIndexDts(rootDir),
        });
      }
    },
    writeBundle(_options, bundle): void {
      if (process.platform === 'win32') return;
      for (const fileName of Object.keys(bundle)) {
        if (!EXECUTABLE_BINS.has(fileName)) continue;
        const fullPath = path.join(outDir, fileName);
        if (!existsSync(fullPath)) continue;
        const head = readFileSync(fullPath, 'utf8').slice(0, 64);
        if (head.startsWith('#!')) {
          chmodSync(fullPath, 0o755);
        }
      }
    },
  };
}
