import type { SnapshotViewModel } from '../../domain/view-model.ts';
import { type AnsiPalette, truncateToWidth } from '../ansi.ts';
import { resolveLineBudget } from '../pack-line.ts';

function formatModelSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  const { name, effort, serviceTier, mode } = vm.model;
  if (name === null) {
    return `${p.gray}${vm.runState}${p.reset}`;
  }
  const tags: string[] = [];
  if (effort !== null) tags.push(effort);
  if (serviceTier !== null) tags.push(serviceTier);
  if (mode !== null) tags.push(mode);
  const meta = tags.length > 0 ? ` ${p.gray}(${tags.join(' · ')})${p.reset}` : '';
  return `${p.bold}${p.cyan}${name}${p.reset}${meta}`;
}

function formatGitSegment(vm: SnapshotViewModel, p: AnsiPalette): string | null {
  if (vm.git === null) return null;
  const color = vm.git.dirty ? p.yellow : p.green;
  return `${p.gray}git:${p.reset}${color}${vm.git.summary}${p.reset}`;
}

export function renderIdentityLine(vm: SnapshotViewModel, palette: AnsiPalette): string {
  const segs = vm.enabledSegments;
  const parts: string[] = [];
  if (segs.has('model')) {
    const m = formatModelSegment(vm, palette);
    if (m !== null) parts.push(m);
  }
  if (segs.has('git')) {
    const g = formatGitSegment(vm, palette);
    if (g !== null) parts.push(g);
  }
  if (parts.length === 0) return '';
  const sep = ` ${palette.gray}│${palette.reset} `;
  return truncateToWidth(parts.join(sep), resolveLineBudget(vm.config.termWidth));
}
