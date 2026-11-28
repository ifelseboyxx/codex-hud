import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { isHighestStableTag } from '../scripts/release.mts';
import { collectArchitectureErrors } from '../scripts/validate-architecture.ts';
import { findEmojiViolations } from '../scripts/validate-no-emoji.mts';
import { validatePackageHygiene } from '../scripts/validate-package-hygiene.mts';
import { validateSourceMaintainability } from '../scripts/validate-source-maintainability.mts';
import { findMisplacedTests } from '../scripts/validate-test-layout.mts';
import { CODEX_HUD_VERSION, NODE_RANGE_LABEL } from '../src/domain/guards.ts';

function withTempRepo(files: Record<string, string>, run: (dir: string) => void): void {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-hud-guard-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function baseMinimalRepo(): Record<string, string> {
  return {
    'src/domain/path-policy.ts':
      'export const CODEX_DENY: readonly string[] = ["auth.json", "config.toml"];\nexport const OK = true;\n',
    'src/domain/a.ts': 'export function calcA(nowMs: number): number { return new Date(nowMs).getTime(); }\n',
    'src/platform/io.ts': 'export function writeHudCacheFile(p: string): string { return p; }\n',
    'src/collectors/feed.ts':
      'import { writeHudCacheFile } from "../platform/io.ts";\nexport function readFeed(): string { return writeHudCacheFile("x"); }\n',
    'src/render/line.ts':
      'import { calcA } from "../domain/a.ts";\nexport function renderLine(t: number): string { return String(calcA(t)); }\n',
    'src/mcp/server.ts':
      'import { renderLine } from "../render/line.ts";\nexport function runMcp(): string { return renderLine(1); }\n',
    'src/cli/cmd.ts':
      'import { readFeed } from "../collectors/feed.ts";\nexport function runCmd(): string { return readFeed(); }\n',
    'src/index.ts':
      'export { CODEX_DENY, OK } from "./domain/path-policy.ts";\nexport { runMcp } from "./mcp/server.ts";\nexport { runCmd } from "./cli/cmd.ts";\n',
  };
}

function baseValidPackageRepo(): Record<string, string> {
  return {
    'package.json': JSON.stringify({
      name: 'codex-hud',
      version: CODEX_HUD_VERSION,
      type: 'module',
      engines: { node: NODE_RANGE_LABEL },
    }),
    'pnpm-workspace.yaml': 'minimumReleaseAge: 1440\nblockExoticSubdeps: true\nallowBuilds: {}\n',
    '.codex-plugin/plugin.json': JSON.stringify({
      name: 'codex-hud',
      version: CODEX_HUD_VERSION,
      skills: './skills/',
      mcpServers: './.mcp.json',
    }),
    '.agents/plugins/marketplace.json': JSON.stringify({
      name: 'codex-hud',
      plugins: [{ name: 'codex-hud', source: { source: 'local', path: './' } }],
    }),
    '.mcp.json': JSON.stringify({
      mcpServers: {
        'codex-hud': { command: 'node', args: ['./dist/mcp-statusline.mjs'], cwd: '.', env_vars: ['CODEX_HOME'] },
      },
    }),
    'skills/codex-hud/SKILL.md':
      '---\nname: codex-hud\ndescription: Valid test skill description for codex-hud.\n---\n',
  };
}

void describe('engineering guardrails (positive controls + negative injections)', () => {
  void it('GRAPH-01: blocks forbidden layer edges and unclassified root src files', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);
      writeFileSync(
        path.join(dir, 'src/cli/cmd.ts'),
        'import { runMcp } from "../mcp/server.ts";\nexport function runCmd(): string { return runMcp(); }\n',
      );
      writeFileSync(path.join(dir, 'src/stray.ts'), 'export const x = 1;\n');
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes('forbidden layer import')));
      assert.ok(errs.some((e) => e.includes('GRAPH-01')));
    });
  });

  void it('GRAPH-02: blocks circular dependencies across src modules', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);
      writeFileSync(
        path.join(dir, 'src/domain/a.ts'),
        'import { calcB } from "./b.ts";\nexport function calcA(n: number): number { return calcB(n); }\n',
      );
      writeFileSync(
        path.join(dir, 'src/domain/b.ts'),
        'import { calcA } from "./a.ts";\nexport function calcB(n: number): number { return calcA(n); }\n',
      );
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes('circular dependency')));
    });
  });

  void it('GRAPH-03: blocks builtins and ambient globals in pure domain and render layers', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);
      writeFileSync(
        path.join(dir, 'src/render/line.ts'),
        'import fs from "node:fs";\nexport function renderLine(): string { return `${String(fs.existsSync("a"))}${process.env.HOME ?? ""}${Date.now()}${new Date().toISOString()}`; }\n',
      );
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes("forbidden runtime builtin 'node:fs'")));
      assert.ok(errs.some((e) => e.includes("ambient 'process.*'")));
      assert.ok(errs.some((e) => e.includes("'Date.now()'")));
      assert.ok(errs.some((e) => e.includes("zero-arg 'new Date()'")));
    });
  });

  void it('AST-01: blocks network modules and global fetch/WebSocket across all src/', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);
      writeFileSync(
        path.join(dir, 'src/cli/cmd.ts'),
        'import net from "node:net";\nexport async function runCmd(): Promise<string> { await import("https"); await globalThis.fetch("x"); new globalThis.WebSocket("ws://x"); return String(Boolean(net)); }\n',
      );
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes("network module 'node:net'")));
      assert.ok(errs.some((e) => e.includes("network module 'https'")));
      assert.ok(errs.some((e) => e.includes("global network API 'fetch'")));
      assert.ok(errs.some((e) => e.includes("global network API 'WebSocket'")));
    });
  });

  void it('AST-02: exempts path-policy denylist and normal prose while blocking secrets and keychain spawns', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      writeFileSync(
        path.join(dir, 'src/cli/cmd.ts'),
        'import { readFeed } from "../collectors/feed.ts";\nexport function runCmd(): string { return `security ok ${readFeed()}`; }\n',
      );
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);

      writeFileSync(
        path.join(dir, 'src/cli/cmd.ts'),
        [
          'import { spawnSync } from "node:child_process";',
          'export function runCmd(): string {',
          '  spawnSync("security", ["find-generic-password"]);',
          '  spawnSync("codex", ["--dangerously-bypass-hook-trust"]);',
          '  return "auth.json config.toml app-server-daemon thread_history_2.sqlite";',
          '}',
          '',
        ].join('\n'),
      );
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes("OS keychain binary 'security'")));
      assert.ok(errs.some((e) => e.includes('--dangerously-bypass-hook-trust')));
      assert.ok(errs.some((e) => e.includes("literal 'auth.json'")));
      assert.ok(errs.some((e) => e.includes("literal 'config.toml'")));
      assert.ok(errs.some((e) => e.includes("literal 'app-server-daemon'")));
      assert.ok(errs.some((e) => e.includes("literal 'thread_history_'")));
    });
  });

  void it('AST-03 & AST-04: enforces single hooks writer, collector raw-fs ban, and single sqlite gateway', () => {
    withTempRepo(
      {
        ...baseMinimalRepo(),
        'src/platform/sqlite-readonly.ts':
          'import sqlite from "node:sqlite";\nexport const hasSqlite = Boolean(sqlite);\n',
        'src/cli/installer/hooks-config.ts':
          'import { writeFileSync } from "node:fs";\nexport function writeHooks(): void { writeFileSync("hooks.json", "{}"); }\n',
        'src/index.ts':
          'export { CODEX_DENY, OK } from "./domain/path-policy.ts";\nexport { hasSqlite } from "./platform/sqlite-readonly.ts";\nexport { writeHooks } from "./cli/installer/hooks-config.ts";\nexport { runMcp } from "./mcp/server.ts";\nexport { runCmd } from "./cli/cmd.ts";\n',
      },
      (dir) => {
        assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);

        writeFileSync(
          path.join(dir, 'src/collectors/feed.ts'),
          'import { writeFileSync } from "node:fs";\nimport { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nexport function readFeed(): string { writeFileSync("hooks.json", "{}"); return String(Boolean(req("node:sqlite"))); }\n',
        );
        writeFileSync(
          path.join(dir, 'src/cli/cmd.ts'),
          'import { readFeed } from "../collectors/feed.ts";\nfunction runFileTransaction(_ops: unknown[]): void {}\nexport function runCmd(): string { runFileTransaction(["hooks.json"]); return readFeed(); }\n',
        );
        const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
        assert.ok(errs.some((e) => e.includes("raw filesystem mutator 'writeFileSync'")));
        assert.ok(errs.some((e) => e.includes('src/cli/cmd.ts: hooks.json and its backup may only be mutated')));
        assert.ok(errs.some((e) => e.includes('may only be imported in src/platform/sqlite-readonly.ts')));
      },
    );
  });

  void it('AST-05: blocks console.log, unused exports, and duplicate top-level functions', () => {
    withTempRepo(baseMinimalRepo(), (dir) => {
      assert.deepEqual(collectArchitectureErrors(dir, { checkSkills: false }).errors, []);
      writeFileSync(
        path.join(dir, 'src/cli/cmd.ts'),
        'import { readFeed } from "../collectors/feed.ts";\nexport function runCmd(): string { console.log("x"); return readFeed(); }\nexport function deadFn(): number { return 1; }\nexport function calcA(): number { return 2; }\n',
      );
      const errs = collectArchitectureErrors(dir, { checkSkills: false }).errors;
      assert.ok(errs.some((e) => e.includes('console.log')));
      assert.ok(errs.some((e) => e.includes("unused export 'deadFn'")));
      assert.ok(errs.some((e) => e.includes("function 'calcA' is defined in")));
    });
  });

  void it('PKG-01: blocks runtime deps, unsafe plugin paths, secret env_vars, and weak supply-chain policy', () => {
    withTempRepo(baseValidPackageRepo(), (dir) => {
      assert.deepEqual(validatePackageHygiene(dir), []);
      writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'codex-hud',
          version: '9.9.9',
          type: 'module',
          engines: { node: '>=18' },
          scripts: { preinstall: 'node scripts/check-env.mts' },
          dependencies: { lodash: '^4.0.0' },
        }),
      );
      writeFileSync(
        path.join(dir, '.codex-plugin/plugin.json'),
        JSON.stringify({ name: 'codex-hud', version: '0.0.1', skills: '../escape/', mcpServers: './.mcp.json' }),
      );
      writeFileSync(
        path.join(dir, '.mcp.json'),
        JSON.stringify({
          mcpServers: {
            'codex-hud': {
              command: 'node',
              args: ['./dist/mcp-statusline.mjs'],
              cwd: '.',
              env_vars: ['OPENAI_API_KEY'],
            },
          },
        }),
      );
      writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'minimumReleaseAge: 10\n');
      const errs = validatePackageHygiene(dir);
      assert.ok(errs.some((e) => e.includes('runtime dependencies must be empty')));
      assert.ok(errs.some((e) => e.includes('engines.node')));
      assert.ok(errs.some((e) => e.includes('preinstall must not invoke repo-only scripts/')));
      assert.ok(errs.some((e) => e.includes('must match CODEX_HUD_VERSION')));
      assert.ok(errs.some((e) => e.includes("must be a './'-relative path")));
      assert.ok(errs.some((e) => e.includes('secret-like variable')));
      assert.ok(errs.some((e) => e.includes('minimumReleaseAge')));

      // Release tag monotonicity helper guards plugin-dist against rollback.
      assert.equal(isHighestStableTag('v0.2.0', ['v0.1.0', 'v0.2.0', 'v0.3.0-rc.1']), true);
      assert.equal(isHighestStableTag('v0.1.0', ['v0.1.0', 'v0.2.0']), false);
      assert.equal(isHighestStableTag('v0.3.0-rc.1', ['v0.1.0', 'v0.3.0-rc.1']), false);
    });
  });

  void it('MAINT-01 & MAINT-02: blocks oversized files, emojis, and misplaced tests', () => {
    withTempRepo(
      {
        'src/domain/ok.ts': 'export const ok = 1;\n',
        'src/domain/__tests__/ok.test.ts': 'export const t = 1;\n',
      },
      (dir) => {
        assert.deepEqual(validateSourceMaintainability(dir), []);
        assert.deepEqual(findEmojiViolations(dir), []);
        assert.deepEqual(findMisplacedTests(dir), []);

        writeFileSync(path.join(dir, 'src/domain/big.ts'), 'export const a = 1;\n'.repeat(505));
        writeFileSync(path.join(dir, 'README.md'), 'Title \u{1F680}\n');
        writeFileSync(path.join(dir, 'src/domain/bad.test.ts'), 'export const t = 1;\n');

        assert.ok(validateSourceMaintainability(dir).some((i) => i.file === 'src/domain/big.ts'));
        assert.ok(findEmojiViolations(dir).some((v) => v.file === 'README.md'));
        assert.deepEqual(findMisplacedTests(dir), ['src/domain/bad.test.ts']);
      },
    );
  });
});
