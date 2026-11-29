import path from 'node:path';

import { readHudConfigLenient } from '../../collectors/config-store.ts';
import { createPassiveRolloutAdapter } from '../../collectors/host-adapter.ts';
import { listRecentCodexSessions } from '../../collectors/session-resolver.ts';
import { resolveEffectiveConfig } from '../../domain/config.ts';
import { SNAPSHOT_MD_PREFIX } from '../../domain/path-policy.ts';
import { PRESET_IDS, type PresetId } from '../../domain/schema.ts';
import { sanitizeTerminalLabel } from '../../domain/text.ts';
import { buildSnapshotViewModel } from '../../domain/view-model.ts';
import { lstatIfPresentSync, readRegularBufferBoundedSync, writeHudCacheFile } from '../../platform/atomic-fs.ts';
import {
  detectTerminalColorMode,
  resolveCodexHome,
  resolveHudHome,
  type RuntimeContext,
} from '../../platform/runtime-context.ts';
import { createWorkspaceRegularFileChecker } from '../../platform/safe-path.ts';
import { INSPECTOR_TABS, type InspectorTab, renderInspectorFrame } from '../../render/surfaces/inspector.ts';
import { renderMarkdownSnapshot } from '../../render/surfaces/markdown.ts';
import { type CommandArgSpec, formatCommandHelp, getBoolArg, getStringArg, parseCommandArgs } from '../parse-args.ts';
import { isInteractiveTty, runAltScreenTtySession, type TtyInputStream, type TtyOutputStream } from '../tty-session.ts';

const SNAPSHOT_SPEC: CommandArgSpec = {
  name: 'snapshot',
  summary: 'Inspect full untruncated Activity Snapshot, list sessions, or emit 0o600 OSC 8 Markdown',
  usage: 'codex-hud snapshot [options]  (shorthand: codex-hud -p)',
  options: {
    popup: { type: 'boolean', short: 'p', description: 'Open interactive alt-screen popup inspector' },
    markdown: { type: 'boolean', short: 'm', description: 'Print full Markdown snapshot to stdout' },
    write: { type: 'boolean', description: 'Persist 0o600 Markdown snapshot inside Hud Home cache' },
    sessions: { type: 'boolean', description: 'List discovered Codex sessions for --thread selection' },
    keybindings: { type: 'boolean', description: 'Print tmux / terminal multiplexer popup keybinding templates' },
    preset: { type: 'string', description: `Layout preset (${PRESET_IDS.join('|')})`, valueLabel: 'preset' },
    thread: { type: 'string', short: 't', description: 'Explicit Codex thread ID', valueLabel: 'id' },
    cwd: { type: 'string', description: 'Target workspace directory', valueLabel: 'dir' },
    'no-color': { type: 'boolean', description: 'Disable ANSI colors' },
  },
};

function formatKeybindingsGuide(): string {
  return [
    '# codex-hud Companion Keybindings & Multiplexer Templates',
    '',
    '## tmux (~/.tmux.conf)',
    'set -g status-interval 2',
    'set -g status-right "#(codex-hud tmux --cwd #{pane_current_path})"',
    'bind-key H display-popup -E -w 85% -h 80% "codex-hud -p --cwd #{pane_current_path}"',
    '',
    '## Zellij (~/.config/zellij/config.kdl)',
    'bind "Alt h" { Run "codex-hud" "-p" { floating true; close_on_exit true; }; }',
    '',
    '## Split-Pane Companion (Any Terminal: Ghostty / WezTerm / Kitty / iTerm2 / Windows Terminal)',
    'codex-hud watch --cwd "$PWD"',
    '',
  ].join('\n');
}

export function handleInspectorKey(
  key: string,
  state: { activeTab: InspectorTab; scrollOffset: number },
): 'quit' | 'refresh' | 'continue' {
  if (key === 'q' || key === 'Q' || key === '\x03') return 'quit';
  if (key === 'r' || key === 'R') return 'refresh';
  if (key === '\t') {
    const idx = INSPECTOR_TABS.indexOf(state.activeTab);
    state.activeTab = INSPECTOR_TABS[(idx + 1) % INSPECTOR_TABS.length] ?? 'overview';
    state.scrollOffset = 0;
    return 'continue';
  }
  if (key >= '1' && key <= '5') {
    state.activeTab = INSPECTOR_TABS[Number.parseInt(key, 10) - 1] ?? 'overview';
    state.scrollOffset = 0;
    return 'continue';
  }
  if (key === 'j' || key === '\x1b[B') state.scrollOffset += 1;
  else if (key === 'k' || key === '\x1b[A') state.scrollOffset = Math.max(0, state.scrollOffset - 1);
  return 'continue';
}

function getSnapshotFilePath(ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>, sessionId: string): string {
  const safeId = sessionId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) || 'latest';
  const { cacheDir } = resolveHudHome(ctx);
  return path.join(cacheDir, `${SNAPSHOT_MD_PREFIX}${safeId}.md`);
}

export function findExistingSnapshotFilePath(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  sessionId: string,
): string | null {
  const filePath = getSnapshotFilePath(ctx, sessionId);
  const st = lstatIfPresentSync(filePath);
  if (st === null || st.isSymbolicLink() || !st.isFile()) return null;
  if (ctx.platform !== 'win32' && (st.mode & 0o077) !== 0) return null;
  return filePath;
}

export function persistMarkdownSnapshotIfChanged(
  ctx: RuntimeContext,
  sessionId: string,
  markdown: string,
  digest: string,
): string {
  const codexHome = resolveCodexHome(ctx);
  const { cacheDir } = resolveHudHome(ctx);
  const filePath = getSnapshotFilePath(ctx, sessionId);
  const existing = readRegularBufferBoundedSync(filePath, 1024 * 1024, {
    requirePrivateMode: true,
    platform: ctx.platform,
  });
  const marker = `digest: ${digest} -->`;
  if (existing !== null && existing.toString('utf8').includes(marker)) {
    return filePath;
  }
  writeHudCacheFile(filePath, markdown, {
    codexHome,
    hudRoot: cacheDir,
    platform: ctx.platform,
    maxBytes: 1024 * 1024,
  });
  return filePath;
}

export async function runSnapshotCommand(
  argv: readonly string[],
  ctx: RuntimeContext,
  options: { readonly forcePopup?: boolean } = {},
): Promise<number> {
  const parsedRes = parseCommandArgs(SNAPSHOT_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(SNAPSHOT_SPEC));
    return 0;
  }

  if (getBoolArg(parsed, 'keybindings')) {
    ctx.stdout.write(formatKeybindingsGuide());
    return 0;
  }

  if (getBoolArg(parsed, 'sessions')) {
    const sessions = listRecentCodexSessions(ctx);
    if (sessions.length === 0) {
      ctx.stdout.write('No Codex sessions found under Codex Home.\n');
      return 0;
    }
    for (const s of sessions.slice(0, 20)) {
      const lockTag = s.isLocked ? '[active]' : '[idle]  ';
      const safeId = sanitizeTerminalLabel(s.threadId);
      const safeTitle = s.title !== null ? sanitizeTerminalLabel(s.title) : '';
      const title = safeTitle.length > 0 ? ` · ${safeTitle}` : '';
      const cwd = s.cwd !== null ? sanitizeTerminalLabel(s.cwd) : '(unknown cwd)';
      ctx.stdout.write(`${lockTag} ${safeId}  ${cwd}${title}\n`);
    }
    return 0;
  }

  const presetRaw = getStringArg(parsed, 'preset');
  if (presetRaw !== undefined && !(PRESET_IDS as readonly string[]).includes(presetRaw)) {
    ctx.stderr.write(`Error: Unknown preset '${presetRaw}'. Expected: ${PRESET_IDS.join(', ')}\n`);
    return 2;
  }

  const loadedCfg = readHudConfigLenient(ctx, { defaultPreset: 'full' });
  const colorMode = getBoolArg(parsed, 'no-color') ? 'none' : detectTerminalColorMode(ctx.env);
  const threadArg = getStringArg(parsed, 'thread');
  const cwdArg = getStringArg(parsed, 'cwd');
  const writeFlag = getBoolArg(parsed, 'write');
  const adapter = createPassiveRolloutAdapter();

  const collectSnapshotBundle = (): {
    readonly vm: ReturnType<typeof buildSnapshotViewModel>;
    readonly renderedMd: ReturnType<typeof renderMarkdownSnapshot>;
    readonly persistedPath: string | null;
  } => {
    const eff = resolveEffectiveConfig(loadedCfg.config, {
      termWidth: ctx.stdout.columns ?? 120,
      detectedColorMode: colorMode,
      presetOverride: presetRaw as PresetId | undefined,
    });
    const state = adapter.collect(ctx, {
      explicitThreadId: threadArg,
      targetCwd: cwdArg,
    });
    const vm = buildSnapshotViewModel(state, eff, ctx.nowMs(), { utcOffsetMinutes: ctx.utcOffsetMinutes });
    const existsRegularFile = createWorkspaceRegularFileChecker(vm.cwd ?? undefined, ctx.platform);
    const renderedMd = renderMarkdownSnapshot(vm, { existsRegularFile });
    const persistedPath = writeFlag
      ? persistMarkdownSnapshotIfChanged(ctx, vm.threadId ?? 'latest', renderedMd.markdown, renderedMd.contentDigest)
      : null;
    return { vm, renderedMd, persistedPath };
  };

  let bundle = collectSnapshotBundle();

  if (getBoolArg(parsed, 'markdown')) {
    ctx.stdout.write(bundle.renderedMd.markdown);
    return 0;
  }

  const wantPopup = options.forcePopup === true || getBoolArg(parsed, 'popup');
  const ttyIn = ctx.stdin as unknown as TtyInputStream;
  const ttyOut = ctx.stdout as unknown as TtyOutputStream;
  if (wantPopup && isInteractiveTty(ttyIn, ttyOut)) {
    const navState: { activeTab: InspectorTab; scrollOffset: number } = {
      activeTab: 'overview',
      scrollOffset: 0,
    };
    await runAltScreenTtySession<void>({
      stdin: ttyIn,
      stdout: ttyOut,
      render: () =>
        renderInspectorFrame(bundle.vm, {
          activeTab: navState.activeTab,
          scrollOffset: navState.scrollOffset,
          maxRows: ttyOut.rows ?? 32,
          interactiveHint: true,
          snapshotFilePath: bundle.persistedPath,
        }),
      onKey: (key, finish) => {
        const res = handleInspectorKey(key, navState);
        if (res === 'quit') finish(undefined);
        else if (res === 'refresh') bundle = collectSnapshotBundle();
      },
      onEscTimeout: (finish) => finish(undefined),
    });
    return 0;
  }

  ctx.stdout.write(`${renderInspectorFrame(bundle.vm, { snapshotFilePath: bundle.persistedPath })}\n`);
  return 0;
}
