import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createDefaultHudConfig, resolveEffectiveConfig } from '../config.ts';
import { createEmptySessionState } from '../session-state.ts';
import { buildSnapshotViewModel } from '../view-model.ts';

void describe('domain/view-model git summary', () => {
  void it('keeps conflict count and upstream inside summary while exposing deduplicated changedFiles', () => {
    const cfg = resolveEffectiveConfig(createDefaultHudConfig('full'));
    const vm = buildSnapshotViewModel(
      {
        ...createEmptySessionState('mcp'),
        cwd: '/work/codex-hud',
        git: {
          branch: 'fix/test',
          detached: false,
          dirty: true,
          changedFiles: 5,
          staged: 1,
          unstaged: 2,
          untracked: 0,
          deleted: 0,
          renamed: 0,
          conflicted: 2,
          stash: 1,
          ahead: 1,
          behind: 0,
        },
      },
      cfg,
      1_000_000,
    );
    assert.equal(vm.git?.changedFiles, 5);
    assert.equal(vm.git?.flags, '=2');
    assert.equal(vm.git?.aheadBehind, '↑1');
    assert.equal(vm.git?.summary, 'fix/test =2 ↑1');
  });
});
