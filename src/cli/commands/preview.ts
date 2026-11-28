import { createDefaultHudConfig, resolveEffectiveConfig } from '../../domain/config.ts';
import { PRESET_IDS, type PresetId } from '../../domain/schema.ts';
import { buildSnapshotViewModel } from '../../domain/view-model.ts';
import { detectTerminalColorMode, type RuntimeContext } from '../../platform/runtime-context.ts';
import { createPreviewSessionState, PREVIEW_FIXTURE_NOW_MS } from '../../render/preview-fixture.ts';
import { renderAnsiBar } from '../../render/surfaces/ansi-bar.ts';
import { renderInspectorFrame } from '../../render/surfaces/inspector.ts';
import { renderMarkdownSnapshot } from '../../render/surfaces/markdown.ts';
import { renderMcpUiTree } from '../../render/surfaces/mcp-uitree.ts';
import { renderTmuxBar } from '../../render/surfaces/tmux-bar.ts';
import {
  type CommandArgSpec,
  formatCommandHelp,
  getBoolArg,
  getStringArg,
  parseCommandArgs,
  parseIntRangeArg,
} from '../parse-args.ts';

const SURFACES = ['ansi', 'tmux', 'inspector', 'markdown', 'uitree'] as const;

const PREVIEW_SPEC: CommandArgSpec = {
  name: 'preview',
  summary: 'Render deterministic offline HUD previews across presets and surfaces',
  usage: 'codex-hud preview [options]',
  options: {
    preset: {
      type: 'string',
      description: `Preset to preview (${PRESET_IDS.join('|')})`,
      valueLabel: 'preset',
    },
    all: { type: 'boolean', description: 'Preview all presets sequentially' },
    surface: {
      type: 'string',
      description: `Target surface (${SURFACES.join('|')})`,
      valueLabel: 'surface',
    },
    width: {
      type: 'string',
      short: 'w',
      description: 'Simulated terminal width in columns (20-500)',
      valueLabel: 'cols',
    },
    'no-color': { type: 'boolean', description: 'Disable ANSI color escapes' },
  },
};

export function runPreviewCommand(argv: readonly string[], ctx: RuntimeContext): number {
  const parsedRes = parseCommandArgs(PREVIEW_SPEC, argv);
  if (!parsedRes.ok) {
    ctx.stderr.write(`Error: ${parsedRes.error}\n`);
    return 2;
  }
  const { parsed } = parsedRes;
  if (parsed.helpRequested) {
    ctx.stdout.write(formatCommandHelp(PREVIEW_SPEC));
    return 0;
  }

  const presetRaw = getStringArg(parsed, 'preset') ?? 'full';
  if (!(PRESET_IDS as readonly string[]).includes(presetRaw)) {
    ctx.stderr.write(`Error: Unknown preset '${presetRaw}'. Expected: ${PRESET_IDS.join(', ')}\n`);
    return 2;
  }
  const surfaceRaw = getStringArg(parsed, 'surface') ?? 'ansi';
  if (!(SURFACES as readonly string[]).includes(surfaceRaw)) {
    ctx.stderr.write(`Error: Unknown surface '${surfaceRaw}'. Expected: ${SURFACES.join(', ')}\n`);
    return 2;
  }

  const widthCheck = parseIntRangeArg(getStringArg(parsed, 'width'), 'width', 20, 500);
  if (!widthCheck.ok) {
    ctx.stderr.write(`Error: ${widthCheck.error}\n`);
    return 2;
  }
  const termWidth = widthCheck.value ?? ctx.stdout.columns ?? 120;
  const detectedColorMode = getBoolArg(parsed, 'no-color') ? 'none' : detectTerminalColorMode(ctx.env);
  const fixture = createPreviewSessionState();
  const presetsToRender: readonly PresetId[] = getBoolArg(parsed, 'all') ? PRESET_IDS : [presetRaw as PresetId];

  const blocks: string[] = [];
  for (const preset of presetsToRender) {
    const eff = resolveEffectiveConfig(createDefaultHudConfig(preset), { termWidth, detectedColorMode });
    const vm = buildSnapshotViewModel(fixture, eff, PREVIEW_FIXTURE_NOW_MS);
    let body: string;
    if (surfaceRaw === 'tmux') {
      body = renderTmuxBar(vm);
    } else if (surfaceRaw === 'inspector') {
      body = renderInspectorFrame(vm);
    } else if (surfaceRaw === 'markdown') {
      body = renderMarkdownSnapshot(vm).markdown.trimEnd();
    } else if (surfaceRaw === 'uitree') {
      body = JSON.stringify(renderMcpUiTree(vm), null, 2);
    } else {
      body = renderAnsiBar(vm);
    }
    blocks.push(presetsToRender.length > 1 ? `[preset: ${preset}]\n${body}` : body);
  }

  ctx.stdout.write(`${blocks.join('\n\n')}\n`);
  return 0;
}
