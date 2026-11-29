import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMainEntry } from '../src/platform/main-entry.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STRICT_SEMVER_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function isStrictSemverTag(tag: string): boolean {
  return STRICT_SEMVER_TAG_RE.test(tag);
}

export function isPrereleaseTag(tag: string): boolean {
  const match = STRICT_SEMVER_TAG_RE.exec(tag);
  return match?.[4] !== undefined;
}

export function isHighestStableTag(tag: string, allTags: readonly string[]): boolean {
  const cur = STRICT_SEMVER_TAG_RE.exec(tag);
  if (!cur?.[1] || !cur[2] || !cur[3] || cur[4] !== undefined) return false;
  const curTuple = [Number.parseInt(cur[1], 10), Number.parseInt(cur[2], 10), Number.parseInt(cur[3], 10)] as const;
  for (const other of allTags) {
    const m = STRICT_SEMVER_TAG_RE.exec(other.trim());
    if (!m?.[1] || !m[2] || !m[3] || m[4] !== undefined) continue;
    const oTuple = [Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10)] as const;
    if (
      oTuple[0] > curTuple[0] ||
      (oTuple[0] === curTuple[0] && oTuple[1] > curTuple[1]) ||
      (oTuple[0] === curTuple[0] && oTuple[1] === curTuple[1] && oTuple[2] > curTuple[2])
    ) {
      return false;
    }
  }
  return true;
}

export function extractChangelogSection(changelogText: string, tag: string): string {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingRe = new RegExp(`^## \\[(?:${escaped}|${escaped.slice(1)})\\][^\\n]*$`, 'm');
  const startMatch = headingRe.exec(changelogText);
  if (!startMatch) {
    throw new Error(`CHANGELOG.md is missing a section heading for ${tag}`);
  }
  const afterHeading = changelogText.slice(startMatch.index + startMatch[0].length).replace(/^\r?\n/, '');
  const nextHeadingIdx = afterHeading.search(/^## \[/m);
  const body = (nextHeadingIdx === -1 ? afterHeading : afterHeading.slice(0, nextHeadingIdx)).trim();
  if (body.length === 0) {
    throw new Error(`CHANGELOG.md section for ${tag} is empty`);
  }
  if (body.includes('<!-- TODO')) {
    throw new Error(`CHANGELOG.md section for ${tag} still contains an unfinished TODO placeholder`);
  }
  return body;
}

function buildInstallHeader(tag: string): string {
  if (isPrereleaseTag(tag)) {
    const ver = tag.startsWith('v') ? tag.slice(1) : tag;
    return [
      '## Quick Install (Pre-release)',
      '',
      '```bash',
      `# Download and extract the attached codex-hud-${tag}-plugin.tar.gz release archive, or install this prerelease:`,
      `npm i -g codex-hud@${ver}`,
      'codex mcp add codex-hud -- codex-hud-mcp',
      '```',
      '',
      `Pre-release tag: \`${tag}\` (does not update the stable \`plugin-dist\` channel; zero external runtime dependencies).`,
      '',
    ].join('\n');
  }
  return [
    '## Quick Install',
    '',
    '```bash',
    '# First-time install (Official Codex Plugin — recommended)',
    'codex plugin marketplace add ifelseboyxx/codex-hud --ref plugin-dist',
    'codex plugin add codex-hud@codex-hud',
    '',
    '# Upgrade an existing Codex Plugin install (then restart Codex CLI)',
    'codex plugin marketplace upgrade codex-hud',
    'codex plugin add codex-hud@codex-hud',
    '```',
    '',
    `Verified release tag: \`${tag}\` (zero external runtime dependencies, strictly read-only Codex Home hot path).`,
    '',
  ].join('\n');
}

export function verifyVersionParity(rootDir: string, expectedTag?: string): string {
  const pkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as { version?: string };
  const plugin = JSON.parse(readFileSync(path.join(rootDir, '.codex-plugin/plugin.json'), 'utf8')) as {
    version?: string;
  };
  if (typeof pkg.version !== 'string' || typeof plugin.version !== 'string') {
    throw new Error('Missing version field in package.json or .codex-plugin/plugin.json');
  }
  if (pkg.version !== plugin.version) {
    throw new Error(`Version mismatch: package.json=${pkg.version}, .codex-plugin/plugin.json=${plugin.version}`);
  }
  const tag = expectedTag ?? `v${pkg.version}`;
  if (!isStrictSemverTag(tag)) {
    throw new Error(`Invalid release tag '${tag}' (expected single-segment SemVer vX.Y.Z)`);
  }
  if (tag !== `v${pkg.version}`) {
    throw new Error(`Tag '${tag}' does not match package.json version 'v${pkg.version}'`);
  }
  return pkg.version;
}

export function stagePluginDistTree(rootDir: string, outDir: string): void {
  const distDir = path.join(rootDir, 'dist');
  if (!existsSync(distDir)) {
    throw new Error("Missing dist/ directory; run 'pnpm build && pnpm dist:check' first.");
  }
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const entriesToCopy = [
    'dist',
    'assets',
    '.agents',
    '.codex-plugin',
    '.mcp.json',
    'skills',
    'package.json',
    'LICENSE',
    'CHANGELOG.md',
    'README.md',
    'README.zh-CN.md',
  ];
  for (const rel of entriesToCopy) {
    const src = path.join(rootDir, rel);
    if (!existsSync(src)) {
      throw new Error(`Missing required plugin-dist artifact: ${rel}`);
    }
    cpSync(src, path.join(outDir, rel), { recursive: true });
  }
}

function runReleaseCli(argv: readonly string[]): number {
  const [subcmd, ...rest] = argv;
  if (subcmd === 'verify-tag') {
    const tag = rest[0];
    const version = verifyVersionParity(REPO_ROOT, tag);
    const changelog = readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
    extractChangelogSection(changelog, tag ?? `v${version}`);
    process.stdout.write(`[OK] release metadata verified for v${version}\n`);
    return 0;
  }
  if (subcmd === 'notes') {
    const tag = rest[0];
    if (!tag || !isStrictSemverTag(tag)) {
      process.stderr.write(`Usage: node scripts/release.mts notes <vX.Y.Z> [--out <file>] [--with-install-header]\n`);
      return 2;
    }
    const changelog = readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');
    const body = extractChangelogSection(changelog, tag);
    const withHeader = rest.includes('--with-install-header');
    const outIdx = rest.indexOf('--out');
    const outFile = outIdx >= 0 ? rest[outIdx + 1] : undefined;
    const finalText = withHeader ? `${buildInstallHeader(tag)}## Changes\n\n${body}\n` : `${body}\n`;
    if (outFile) {
      writeFileSync(outFile, finalText, 'utf8');
    } else {
      process.stdout.write(finalText);
    }
    return 0;
  }
  if (subcmd === 'is-highest-stable') {
    const tag = rest[0];
    if (!tag) {
      process.stderr.write('Usage: node scripts/release.mts is-highest-stable <vX.Y.Z> [--tags <csv>]\n');
      return 2;
    }
    const tagsIdx = rest.indexOf('--tags');
    const tagsList =
      tagsIdx >= 0 && rest[tagsIdx + 1] !== undefined
        ? rest[tagsIdx + 1]!.split(',').map((s) => s.trim())
        : readFileSync(0, 'utf8')
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
    process.stdout.write(`${isHighestStableTag(tag, tagsList) ? 'true' : 'false'}\n`);
    return 0;
  }
  if (subcmd === 'stage-plugin-dist') {
    const outDir = rest[0];
    if (!outDir) {
      process.stderr.write('Usage: node scripts/release.mts stage-plugin-dist <output-dir>\n');
      return 2;
    }
    verifyVersionParity(REPO_ROOT);
    stagePluginDistTree(REPO_ROOT, path.resolve(outDir));
    process.stdout.write(`[OK] staged plugin-dist tree at ${path.resolve(outDir)}\n`);
    return 0;
  }
  process.stderr.write('Usage: node scripts/release.mts <verify-tag|notes|is-highest-stable|stage-plugin-dist> ...\n');
  return 2;
}

if (isMainEntry(import.meta.url)) {
  try {
    process.exitCode = runReleaseCli(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[FAIL] release: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
