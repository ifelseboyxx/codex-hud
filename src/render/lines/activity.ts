import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth, visibleLen } from '../ansi.ts';
import { wrapOsc8Link } from '../file-link.ts';
import { resolveLineBudget } from '../pack-line.ts';

export interface ActivityLineRenderOptions {
  readonly snapshotUri?: string | null;
}

export function formatActivitySummaryTokens(vm: SnapshotViewModel): string[] {
  const s = vm.activity.summary;
  const parts: string[] = [];
  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const runTag = s.toolsRunning > 0 ? `*${s.toolsRunning}/` : '';
    const failTag = s.toolsFailed > 0 ? ` !${s.toolsFailed}` : '';
    parts.push(`tools:${runTag}${totalTools}${failTag}`);
  }
  if (s.skillsLoaded > 0 || s.skillsInvoked > 0) {
    const inv = s.skillsInvoked > 0 ? `${s.skillsInvoked}/` : '';
    parts.push(`skills:${inv}${s.skillsLoaded}`);
  }
  if (s.mcpsMounted > 0 || s.mcpsRunning > 0) {
    const runTag = s.mcpsRunning > 0 ? `*${s.mcpsRunning}/` : '';
    const failTag = s.mcpsFailed > 0 ? ` !${s.mcpsFailed}` : '';
    parts.push(`mcps:${runTag}${s.mcpsMounted}${failTag}`);
  }
  if (s.agentsTotal > 0) {
    const runTag = s.agentsRunning > 0 ? `*${s.agentsRunning}/` : '';
    parts.push(`agents:${runTag}${s.agentsTotal}`);
  }
  return parts;
}

export function renderActivityLine(
  vm: SnapshotViewModel,
  palette: AnsiPalette,
  options: ActivityLineRenderOptions = {},
): string {
  const s = vm.activity.summary;
  const parts: string[] = [];

  const totalTools = s.toolsRunning + s.toolsCompleted + s.toolsFailed;
  if (totalTools > 0) {
    const runTag = s.toolsRunning > 0 ? `${palette.cyan}*${s.toolsRunning}${palette.reset}/` : '';
    const failTag = s.toolsFailed > 0 ? ` ${palette.red}!${s.toolsFailed}${palette.reset}` : '';
    parts.push(`${palette.gray}tools${palette.reset} ${runTag}${palette.white}${totalTools}${palette.reset}${failTag}`);
  }

  if (s.skillsLoaded > 0 || s.skillsInvoked > 0) {
    const inv = s.skillsInvoked > 0 ? `${palette.green}${s.skillsInvoked}${palette.reset}/` : '';
    parts.push(`${palette.gray}skills${palette.reset} ${inv}${palette.white}${s.skillsLoaded}${palette.reset}`);
  }

  if (s.mcpsMounted > 0 || s.mcpsRunning > 0) {
    const runTag = s.mcpsRunning > 0 ? `${palette.cyan}*${s.mcpsRunning}${palette.reset}/` : '';
    const failTag = s.mcpsFailed > 0 ? ` ${palette.red}!${s.mcpsFailed}${palette.reset}` : '';
    parts.push(
      `${palette.gray}mcps${palette.reset} ${runTag}${palette.white}${s.mcpsMounted}${palette.reset}${failTag}`,
    );
  }

  if (s.agentsTotal > 0) {
    const runTag = s.agentsRunning > 0 ? `${palette.magenta}*${s.agentsRunning}${palette.reset}/` : '';
    parts.push(`${palette.gray}agents${palette.reset} ${runTag}${palette.white}${s.agentsTotal}${palette.reset}`);
  }

  if (parts.length === 0) return '';
  const sep = ` ${palette.gray}·${palette.reset} `;
  let line = `${palette.gray}act${palette.reset} ${parts.join(sep)}`;
  const budget = resolveLineBudget(vm.config.termWidth);
  if (options.snapshotUri) {
    const tail = ` ${palette.gray}· ${wrapOsc8Link('snapshot', options.snapshotUri)}${palette.reset}`;
    if (visibleLen(line) + visibleLen(tail) <= budget) {
      line += tail;
    }
  }
  return truncateToWidth(line, budget);
}
