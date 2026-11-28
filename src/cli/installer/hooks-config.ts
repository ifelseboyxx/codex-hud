/* @host-contract
 * Sole authorized ~/.codex/hooks.json mutator (AST-03; docs/host-contracts.md §4):
 * - Strictly appends async:true hook groups so existing Codex positional trust hashes
 *   ([hooks.state."<path>:<event>:<group>:<handler>"]) are never shifted on wire.
 * - Unwire removes strictly canonical-path-owned entries and warns if downstream foreign hooks shifted.
 */
import path from 'node:path';

import { isPlainObject } from '../../domain/guards.ts';
import {
  CODEX_HOOK_EVENTS,
  type CodexHookEventName,
  formatHookCommand,
  isOwnedHookCommand,
} from '../../domain/hook-ownership.ts';
import { HUD_HOOKS_BACKUP_FILENAME, HUD_HOOKS_LOCK_FILENAME } from '../../domain/path-policy.ts';
import {
  DEFAULT_MAX_REGULAR_JSON_BYTES,
  ensurePrivateDirSync,
  lstatIfPresentSync,
  PRIVATE_FILE_MODE,
  readJsonObjectWithHashSync,
} from '../../platform/atomic-fs.ts';
import { withFileLocksSync } from '../../platform/file-lock.ts';
import type { RuntimeContext } from '../../platform/runtime-context.ts';
import { resolveCodexHome, resolveHudHome } from '../../platform/runtime-context.ts';
import { assertNotInsideCodexHome, realpathExistingPrefixSync } from '../../platform/safe-path.ts';
import { type FileTransactionOptions, type PlannedFileOp, runFileTransaction } from '../../platform/transaction.ts';

export interface HooksPaths {
  readonly hooksPath: string;
  readonly backupPath: string;
  readonly lockPath: string;
}

export interface WireHooksResult {
  readonly hooksPath: string;
  readonly backupPath: string;
  readonly command: string;
  readonly addedEvents: readonly CodexHookEventName[];
  readonly updatedEvents: readonly CodexHookEventName[];
  readonly unchangedEvents: readonly CodexHookEventName[];
}

export interface UnwireHooksResult {
  readonly hooksPath: string;
  readonly removedEvents: readonly CodexHookEventName[];
  readonly shiftedDownstreamEvents: readonly CodexHookEventName[];
  readonly remainingForeignGroups: number;
}

export interface HooksInspectionStatus {
  readonly hooksPath: string;
  readonly exists: boolean;
  readonly validJson: boolean;
  readonly parseError: string | null;
  readonly wiredEvents: readonly CodexHookEventName[];
  readonly foreignGroups: number;
}

export function getHooksConfigPaths(ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>): HooksPaths {
  const codexHome = resolveCodexHome(ctx);
  const { configDir } = resolveHudHome(ctx);
  return {
    hooksPath: path.join(codexHome, 'hooks.json'),
    backupPath: path.join(configDir, HUD_HOOKS_BACKUP_FILENAME),
    lockPath: path.join(configDir, HUD_HOOKS_LOCK_FILENAME),
  };
}

function buildOwnedHandler(command: string): Record<string, unknown> {
  return {
    type: 'command',
    command,
    async: true,
    timeout: 10,
  };
}

function buildHookGroup(command: string): Record<string, unknown> {
  return {
    hooks: [buildOwnedHandler(command)],
  };
}

function isOwnedHandlerEntry(
  handler: unknown,
  ownedScriptPath: string,
  ctx: Pick<RuntimeContext, 'homedir' | 'platform'>,
): boolean {
  return (
    isPlainObject(handler) &&
    handler.type === 'command' &&
    isOwnedHookCommand(handler.command, ownedScriptPath, {
      homeDir: ctx.homedir,
      platform: ctx.platform,
      canonicalize: realpathExistingPrefixSync,
    })
  );
}

function groupContainsOwnedHandler(
  group: unknown,
  ownedScriptPath: string,
  ctx: Pick<RuntimeContext, 'homedir' | 'platform'>,
): boolean {
  if (!isPlainObject(group) || !Array.isArray(group.hooks)) return false;
  return group.hooks.some((handler) => isOwnedHandlerEntry(handler, ownedScriptPath, ctx));
}

function cloneHooksDocument(raw: Record<string, unknown> | null): {
  readonly root: Record<string, unknown>;
  readonly hooksMap: Record<string, unknown[]>;
} {
  const root: Record<string, unknown> = raw !== null ? { ...raw } : {};
  const existingHooks = root.hooks;
  if (existingHooks !== undefined && !isPlainObject(existingHooks)) {
    throw new Error("Invalid hooks.json: top-level 'hooks' field must be an object");
  }
  const hooksMap: Record<string, unknown[]> = {};
  if (isPlainObject(existingHooks)) {
    for (const [eventName, rawGroups] of Object.entries(existingHooks)) {
      if (!Array.isArray(rawGroups)) {
        throw new Error(`Invalid hooks.json: 'hooks.${eventName}' must be an array`);
      }
      hooksMap[eventName] = [...rawGroups];
    }
  }
  root.hooks = hooksMap;
  return { root, hooksMap };
}

export function wireCodexHooks(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir' | 'nowMs'>,
  cliScriptPath: string,
  options: { readonly txOptions?: FileTransactionOptions } = {},
): WireHooksResult {
  const codexHome = resolveCodexHome(ctx);
  const command = formatHookCommand(cliScriptPath, ctx.platform, { useNode: true });
  const paths = getHooksConfigPaths(ctx);
  assertNotInsideCodexHome(paths.lockPath, codexHome, ctx.platform);
  assertNotInsideCodexHome(paths.backupPath, codexHome, ctx.platform);
  ensurePrivateDirSync(path.dirname(paths.backupPath), ctx.platform);

  return withFileLocksSync([paths.lockPath], () => {
    const loaded = readJsonObjectWithHashSync(paths.hooksPath, true, DEFAULT_MAX_REGULAR_JSON_BYTES);
    const { root, hooksMap } = cloneHooksDocument(loaded?.raw ?? null);

    const addedEvents: CodexHookEventName[] = [];
    const updatedEvents: CodexHookEventName[] = [];
    const unchangedEvents: CodexHookEventName[] = [];
    const desiredHandler = buildOwnedHandler(command);
    const desiredHandlerJson = JSON.stringify(desiredHandler);

    for (const eventName of CODEX_HOOK_EVENTS) {
      const groups = hooksMap[eventName] ?? [];
      const ownedIdx = groups.findIndex((g) => groupContainsOwnedHandler(g, cliScriptPath, ctx));
      if (ownedIdx === -1) {
        // Strictly append to tail so pre-existing Codex positional trust indices never shift.
        groups.push(buildHookGroup(command));
        addedEvents.push(eventName);
      } else {
        const existingGroup = groups[ownedIdx] as Record<string, unknown> & { hooks: unknown[] };
        let changed = false;
        const nextHandlers = existingGroup.hooks.map((handler) => {
          if (!isOwnedHandlerEntry(handler, cliScriptPath, ctx)) return handler;
          if (JSON.stringify(handler) !== desiredHandlerJson) {
            changed = true;
            return desiredHandler;
          }
          return handler;
        });
        if (changed) {
          groups[ownedIdx] = { ...existingGroup, hooks: nextHandlers };
          updatedEvents.push(eventName);
        } else {
          unchangedEvents.push(eventName);
        }
      }
      hooksMap[eventName] = groups;
    }

    const planned: PlannedFileOp[] = [];
    if (lstatIfPresentSync(paths.backupPath) === null) {
      planned.push({
        kind: 'write-json',
        filePath: paths.backupPath,
        payload: {
          v: 1,
          wiredCommand: command,
          hadHooksFile: loaded !== null,
          previousHooks: loaded?.raw ?? null,
          savedAt: new Date(ctx.nowMs()).toISOString(),
        },
        mode: PRIVATE_FILE_MODE,
      });
    }
    planned.push({
      kind: 'write-json',
      filePath: paths.hooksPath,
      payload: root,
      mode: PRIVATE_FILE_MODE,
      expectedBaseSha256: loaded?.sha256 ?? null,
    });

    runFileTransaction(planned, options.txOptions);

    return {
      hooksPath: paths.hooksPath,
      backupPath: paths.backupPath,
      command,
      addedEvents,
      updatedEvents,
      unchangedEvents,
    };
  });
}

export function unwireCodexHooks(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  cliScriptPath: string,
  options: { readonly txOptions?: FileTransactionOptions } = {},
): UnwireHooksResult {
  const codexHome = resolveCodexHome(ctx);
  const paths = getHooksConfigPaths(ctx);
  assertNotInsideCodexHome(paths.lockPath, codexHome, ctx.platform);
  assertNotInsideCodexHome(paths.backupPath, codexHome, ctx.platform);
  ensurePrivateDirSync(path.dirname(paths.lockPath), ctx.platform);

  return withFileLocksSync([paths.lockPath], () => {
    const loaded = readJsonObjectWithHashSync(paths.hooksPath, true, DEFAULT_MAX_REGULAR_JSON_BYTES);
    if (loaded === null) {
      return {
        hooksPath: paths.hooksPath,
        removedEvents: [],
        shiftedDownstreamEvents: [],
        remainingForeignGroups: 0,
      };
    }

    const { root, hooksMap } = cloneHooksDocument(loaded.raw);
    const removedEvents: CodexHookEventName[] = [];
    const shiftedDownstreamEvents: CodexHookEventName[] = [];
    let remainingForeignGroups = 0;

    for (const [eventName, groups] of Object.entries(hooksMap)) {
      const kept: unknown[] = [];
      let removedAnyInEvent = false;
      let foreignShifted = false;

      for (let preGroupIdx = 0; preGroupIdx < groups.length; preGroupIdx += 1) {
        const group = groups[preGroupIdx];
        if (!groupContainsOwnedHandler(group, cliScriptPath, ctx)) {
          const postGroupIdx = kept.length;
          if (postGroupIdx !== preGroupIdx) foreignShifted = true;
          kept.push(group);
          remainingForeignGroups += 1;
          continue;
        }
        const groupObj = group as Record<string, unknown> & { hooks: unknown[] };
        const foreignHandlers: unknown[] = [];
        for (let preHandlerIdx = 0; preHandlerIdx < groupObj.hooks.length; preHandlerIdx += 1) {
          const handler = groupObj.hooks[preHandlerIdx];
          if (isOwnedHandlerEntry(handler, cliScriptPath, ctx)) {
            removedAnyInEvent = true;
            continue;
          }
          const postGroupIdx = kept.length;
          const postHandlerIdx = foreignHandlers.length;
          if (postGroupIdx !== preGroupIdx || postHandlerIdx !== preHandlerIdx) {
            foreignShifted = true;
          }
          foreignHandlers.push(handler);
        }
        if (foreignHandlers.length > 0) {
          kept.push({ ...groupObj, hooks: foreignHandlers });
          remainingForeignGroups += 1;
        }
      }

      if (removedAnyInEvent && (CODEX_HOOK_EVENTS as readonly string[]).includes(eventName)) {
        removedEvents.push(eventName as CodexHookEventName);
        if (foreignShifted) shiftedDownstreamEvents.push(eventName as CodexHookEventName);
      }
      if (kept.length > 0) {
        hooksMap[eventName] = kept;
      } else {
        delete hooksMap[eventName];
      }
    }

    const planned: PlannedFileOp[] = [
      {
        kind: 'write-json',
        filePath: paths.hooksPath,
        payload: root,
        mode: PRIVATE_FILE_MODE,
        expectedBaseSha256: loaded.sha256,
      },
    ];
    if (lstatIfPresentSync(paths.backupPath) !== null) {
      planned.push({ kind: 'delete', filePath: paths.backupPath });
    }
    runFileTransaction(planned, options.txOptions);

    return {
      hooksPath: paths.hooksPath,
      removedEvents,
      shiftedDownstreamEvents,
      remainingForeignGroups,
    };
  });
}

export function inspectCodexHooksStatus(
  ctx: Pick<RuntimeContext, 'env' | 'platform' | 'homedir'>,
  cliScriptPath: string,
): HooksInspectionStatus {
  const paths = getHooksConfigPaths(ctx);
  if (lstatIfPresentSync(paths.hooksPath) === null) {
    return {
      hooksPath: paths.hooksPath,
      exists: false,
      validJson: true,
      parseError: null,
      wiredEvents: [],
      foreignGroups: 0,
    };
  }
  try {
    const loaded = readJsonObjectWithHashSync(paths.hooksPath, true, DEFAULT_MAX_REGULAR_JSON_BYTES);
    const { hooksMap } = cloneHooksDocument(loaded?.raw ?? null);
    const wiredEvents: CodexHookEventName[] = [];
    let foreignGroups = 0;
    for (const [eventName, groups] of Object.entries(hooksMap)) {
      for (const group of groups) {
        if (groupContainsOwnedHandler(group, cliScriptPath, ctx)) {
          if ((CODEX_HOOK_EVENTS as readonly string[]).includes(eventName)) {
            wiredEvents.push(eventName as CodexHookEventName);
          }
        } else {
          foreignGroups += 1;
        }
      }
    }
    return {
      hooksPath: paths.hooksPath,
      exists: true,
      validJson: true,
      parseError: null,
      wiredEvents,
      foreignGroups,
    };
  } catch (err) {
    return {
      hooksPath: paths.hooksPath,
      exists: true,
      validJson: false,
      parseError: err instanceof Error ? err.message : String(err),
      wiredEvents: [],
      foreignGroups: 0,
    };
  }
}
