import { formatCompactTokens, formatDurationMs } from '../../domain/telemetry.ts';
import { sanitizeTerminalText } from '../../domain/text.ts';
import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { resolveMarkdownFileTargetLink } from '../file-link.ts';
import { formatQuotaResetSuffix } from '../lines/usage.ts';

export interface MarkdownSnapshotOptions {
  readonly existsRegularFile?: (absPath: string) => boolean;
}

export interface RenderedMarkdownSnapshot {
  readonly markdown: string;
  readonly contentDigest: string;
}

function fnv1a64Hex(input: string, seedHi: number, seedLo: number): string {
  let hi = seedHi >>> 0;
  let lo = seedLo >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    lo ^= code & 0xff;
    const tLo = Math.imul(lo, 0x01000193) >>> 0;
    const tHi = (Math.imul(hi, 0x01000193) + Math.imul(lo, 0x00000100)) >>> 0;
    lo = tLo;
    hi = (tHi ^ (code >>> 8)) >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

function computeStableContentDigest(body: string): string {
  return `${fnv1a64Hex(body, 0xcbf29ce4, 0x84222325)}${fnv1a64Hex(body, 0x9e3779b9, 0x7f4a7c15)}`;
}

function escapeMdText(raw: string): string {
  return sanitizeTerminalText(raw)
    .replaceAll('\\', '\\\\')
    .replaceAll('`', '\\`')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)')
    .replaceAll('<', '\\<')
    .replaceAll('>', '\\>')
    .replaceAll('!', '\\!')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('|', '\\|')
    .replaceAll('#', '\\#')
    .replaceAll('~', '\\~');
}

function formatMdCodeSpan(raw: string, inTableCell: boolean = false): string {
  const clean = sanitizeTerminalText(raw);
  const body = inTableCell ? clean.replaceAll('|', '\\|') : clean;
  let maxRun = 0;
  let curRun = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '`') {
      curRun += 1;
      if (curRun > maxRun) maxRun = curRun;
    } else {
      curRun = 0;
    }
  }
  const fence = '`'.repeat(maxRun + 1);
  const needsPad =
    body.length > 0 &&
    (body.startsWith('`') || body.endsWith('`') || (body.startsWith(' ') && body.endsWith(' ') && body.trim() !== ''));
  return needsPad ? `${fence} ${body} ${fence}` : `${fence}${body}${fence}`;
}

export function renderMarkdownSnapshot(
  vm: SnapshotViewModel,
  options: MarkdownSnapshotOptions = {},
): RenderedMarkdownSnapshot {
  const existsRegularFile = options.existsRegularFile ?? ((): boolean => false);
  const hasIdentity = vm.enabledLines.includes('identity');
  const hasUsage = vm.enabledLines.includes('usage');
  const hasActivity = vm.enabledLines.includes('activity');
  const segs = vm.enabledSegments;

  const displayLines: string[] = [];
  const digestLines: string[] = [];
  const pushBoth = (line: string): void => {
    displayLines.push(line);
    digestLines.push(line);
  };

  pushBoth('# Codex HUD Activity Snapshot');
  pushBoth('');
  pushBoth(`- **Source**: ${formatMdCodeSpan(vm.source)} (${escapeMdText(vm.runState)})`);
  if (vm.threadId !== null) pushBoth(`- **Thread**: ${formatMdCodeSpan(vm.threadId)}`);
  if (vm.title !== null) pushBoth(`- **Title**: ${escapeMdText(vm.title)}`);
  if (vm.cwd !== null) pushBoth(`- **Workspace**: ${formatMdCodeSpan(vm.cwd)}`);
  if (hasIdentity && segs.has('model') && vm.model.name !== null) {
    const tags = [vm.model.effort, vm.model.serviceTier, vm.model.mode]
      .filter((t): t is string => t !== null)
      .map(escapeMdText);
    pushBoth(`- **Model**: ${formatMdCodeSpan(vm.model.name)}${tags.length > 0 ? ` (${tags.join(', ')})` : ''}`);
  }
  if (hasIdentity && segs.has('git') && vm.git !== null) {
    pushBoth(`- **Git**: ${formatMdCodeSpan(vm.git.summary)}`);
  }
  pushBoth('');

  pushBoth('## Telemetry');
  pushBoth('');
  pushBoth('| Metric | Value |');
  pushBoth('| :--- | :--- |');
  if (hasUsage && segs.has('context') && vm.context.usedPercent !== null) {
    const tok =
      vm.context.usedTokens !== null && vm.context.effectiveWindow !== null
        ? ` (${formatCompactTokens(vm.context.usedTokens)}/${formatCompactTokens(vm.context.effectiveWindow)})`
        : '';
    pushBoth(`| Context | ${Math.round(vm.context.usedPercent)}%${tok} |`);
  }
  if (hasUsage && segs.has('quota') && vm.quota !== null) {
    for (const win of vm.quota.windows) {
      const safeLabel = escapeMdText(win.label);
      const pct = Math.round(win.remainingPercent);
      const suffix = formatQuotaResetSuffix(win);
      const rendered = suffix.length > 0 ? `${safeLabel} ${pct}% ${suffix}` : `${safeLabel} ${pct}%`;
      displayLines.push(`| Quota (${safeLabel}) | ${rendered} |`);
      const resetPart = win.resetsAtSec !== null ? `reset=${win.resetsAtSec}` : 'reset=none';
      const expPart = win.windowExpired ? 'expired' : 'active';
      digestLines.push(
        `| Quota (${win.label}) | rem=${pct} used=${Math.round(win.usedPercent)} ${resetPart} ${expPart} |`,
      );
    }
  }
  if (hasUsage && segs.has('cost') && vm.cost !== null) {
    pushBoth(`| Cost | ${escapeMdText(vm.cost.formatted)} |`);
  }
  if (hasUsage && segs.has('perf')) {
    if (vm.performance.cache.hitPercent !== null) {
      const tag = vm.performance.cache.isCumulativeFallback ? '~' : '';
      pushBoth(`| Cache Hit | ${tag}${Math.round(vm.performance.cache.hitPercent)}% |`);
    }
    if (vm.performance.lastTurnTtftMs !== null) {
      pushBoth(`| Last-Turn TTFT | ${formatDurationMs(vm.performance.lastTurnTtftMs)} |`);
    }
    if (vm.performance.decodeTokensPerSec !== null) {
      pushBoth(`| Decode Speed | ${vm.performance.decodeTokensPerSec.toFixed(1)} tok/s |`);
    }
  }
  pushBoth('');

  if (hasUsage && segs.has('badges') && vm.badges.length > 0) {
    pushBoth('## Alerts');
    pushBoth('');
    for (const badge of vm.badges) {
      pushBoth(`- [${escapeMdText(badge.severity)}] ${escapeMdText(badge.label)}`);
    }
    pushBoth('');
  }

  if (hasActivity || vm.enabledLines.includes('tools')) {
    pushBoth(`## Tools (${vm.activity.tools.length})`);
    pushBoth('');
    if (vm.activity.tools.length === 0) {
      pushBoth('_None_');
    } else {
      pushBoth('| Status | Tool | Target | Count | Duration |');
      pushBoth('| :--- | :--- | :--- | ---: | ---: |');
      for (const item of vm.activity.tools) {
        let targetCell = '-';
        if (item.target !== null) {
          const uri = resolveMarkdownFileTargetLink(item.target, vm.cwd ?? undefined, existsRegularFile);
          targetCell = uri !== null ? `[${escapeMdText(item.target)}](${uri})` : formatMdCodeSpan(item.target, true);
        }
        const dur = item.durationMs !== null ? formatDurationMs(item.durationMs) : '-';
        pushBoth(
          `| ${escapeMdText(item.status)} | ${formatMdCodeSpan(item.name, true)} | ${targetCell} | ${item.count} | ${dur} |`,
        );
      }
    }
    pushBoth('');
  }

  if (hasActivity || vm.enabledLines.includes('skills')) {
    const skillCount =
      vm.activity.summary.skillsInvoked > 0
        ? `${vm.activity.summary.skillsInvoked}/${vm.activity.skills.length}`
        : `${vm.activity.skills.length}`;
    pushBoth(`## Skills (${skillCount})`);
    pushBoth('');
    if (vm.activity.skills.length === 0) {
      pushBoth('_None_');
    } else {
      for (const item of vm.activity.skills) {
        pushBoth(`- ${formatMdCodeSpan(item.name)} (${escapeMdText(item.source)}, calls: ${item.invokedCount})`);
      }
    }
    pushBoth('');
  }

  if (hasActivity || vm.enabledLines.includes('mcps')) {
    const mcpCount =
      vm.activity.summary.mcpsInvoked > 0
        ? `${vm.activity.summary.mcpsInvoked}/${vm.activity.mcps.length}`
        : `${vm.activity.mcps.length}`;
    pushBoth(`## MCPs (${mcpCount})`);
    pushBoth('');
    if (vm.activity.mcps.length === 0) {
      pushBoth('_None_');
    } else {
      for (const item of vm.activity.mcps) {
        const label = item.tool !== null ? `${item.server}:${item.tool}` : item.server;
        pushBoth(
          `- ${formatMdCodeSpan(label)} [${escapeMdText(item.status)}] (calls: ${item.callCount}, fails: ${item.failCount})`,
        );
      }
    }
    pushBoth('');
  }

  if (hasActivity || vm.enabledLines.includes('agents')) {
    pushBoth(`## Agents (${vm.activity.agents.length})`);
    pushBoth('');
    if (vm.activity.agents.length === 0) {
      pushBoth('_None_');
    } else {
      for (const item of vm.activity.agents) {
        const role = item.role !== null ? ` (${escapeMdText(item.role)})` : '';
        const model = item.model !== null ? ` · ${formatMdCodeSpan(item.model)}` : '';
        pushBoth(`- ${formatMdCodeSpan(item.name)}${role} [${escapeMdText(item.status)}]${model}`);
      }
    }
  }

  const displayBody = `${displayLines.join('\n')}\n`;
  const digestBody = `${digestLines.join('\n')}\n`;
  const contentDigest = computeStableContentDigest(digestBody);
  const generatedIso = new Date(vm.generatedAtMs).toISOString();
  const markdown = `${displayBody}\n<!-- generated: ${generatedIso} digest: ${contentDigest} -->\n`;
  return { markdown, contentDigest };
}
