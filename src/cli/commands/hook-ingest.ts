/* @host-contract
 * Passive async Codex Hook observer (docs/host-contracts.md §4):
 * - Bounded stdin (<= 512 KiB, <= 400ms timeout), field allowlist only (drops prompts/tool_input/tool_response),
 *   writes strictly 0o600 marker inside Hud Home, emits ZERO stdout, and ALWAYS exits 0.
 */
import { type HookIngestPayload, recordHookEventPayload } from '../../collectors/hook-state.ts';
import { isPlainObject, stripUnsafeKeys } from '../../domain/guards.ts';
import type { RuntimeContext } from '../../platform/runtime-context.ts';

const MAX_HOOK_STDIN_BYTES = 512 * 1024;
const DEFAULT_HOOK_READ_TIMEOUT_MS = 400;

function readBoundedStdin(stdin: NodeJS.ReadableStream, maxBytes: number, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('error', onErr);
      if (typeof stdin.pause === 'function') stdin.pause();
      (stdin as { unref?: () => void }).unref?.();
      resolve(value);
    };

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        finish(null);
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      finish(Buffer.concat(chunks, total).toString('utf8'));
    };

    const onErr = (): void => {
      finish(null);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    stdin.on('data', onData);
    stdin.on('end', onEnd);
    stdin.on('error', onErr);
    if (typeof stdin.resume === 'function') stdin.resume();
  });
}

function ingestHookJsonText(rawText: string, ctx: RuntimeContext): boolean {
  if (rawText.trim().length === 0 || Buffer.byteLength(rawText, 'utf8') > MAX_HOOK_STDIN_BYTES) {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return false;
  }
  const clean = stripUnsafeKeys(parsed);
  if (!isPlainObject(clean)) return false;

  // Allowlist strictly non-sensitive identifiers; discard prompt, tool_input, tool_response, and assistant text.
  const projected: HookIngestPayload = {
    session_id: clean.session_id,
    hook_event_name: clean.hook_event_name,
    cwd: clean.cwd,
    model: clean.model,
    tool_name: clean.tool_name,
    agent_id: clean.agent_id,
    agent_type: clean.agent_type,
  };
  return recordHookEventPayload(projected, ctx) !== null;
}

export async function runHookIngestCommand(
  _argv: readonly string[],
  ctx: RuntimeContext,
  options: { readonly timeoutMs?: number } = {},
): Promise<number> {
  try {
    const raw = await readBoundedStdin(
      ctx.stdin,
      MAX_HOOK_STDIN_BYTES,
      options.timeoutMs ?? DEFAULT_HOOK_READ_TIMEOUT_MS,
    );
    if (raw !== null) {
      ingestHookJsonText(raw, ctx);
    }
  } catch {
    // Passive hook observer must never block or fail Codex turns.
  }
  return 0;
}
