import { StringDecoder } from 'node:string_decoder';

import { isPlainObject, stripUnsafeKeys } from '../domain/guards.ts';
import type { WritableTerminalStream } from '../platform/runtime-context.ts';

const MAX_RPC_LINE_BYTES = 1024 * 1024;

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export type JsonRpcHandler = (method: string, params: Record<string, unknown>, id: string | number | null) => unknown;

export interface StdioRpcServerHandle {
  readonly close: () => void;
  readonly closed: Promise<void>;
}

interface EventedWritableStream extends WritableTerminalStream {
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  /** Duck-type check for Node Writable streams whose `write(chunk, cb)` invokes callbacks. */
  end?: unknown;
  readonly destroyed?: boolean;
  readonly writableEnded?: boolean;
  write(chunk: string, callback?: (err?: Error | null) => void): boolean;
}

interface InspectableReadableStream extends NodeJS.ReadableStream {
  unref?(): unknown;
  readonly readableEnded?: boolean;
  readonly destroyed?: boolean;
}

interface SafeFrameWriter {
  readonly write: (response: JsonRpcResponse) => void;
  readonly onServerClosed: () => void;
}

function createSafeFrameWriter(stdout: WritableTerminalStream, onBroken: () => void): SafeFrameWriter {
  const stream = stdout as EventedWritableStream;
  const hasEvents = typeof stream.on === 'function' && typeof stream.off === 'function';
  const supportsWriteCallback = hasEvents && typeof stream.end === 'function';
  let serverClosed = false;
  let broken = false;
  let errorDetached = !hasEvents;
  let pendingWrites = 0;
  let pendingErrorEmit = false;
  let detachTimer: ReturnType<typeof setImmediate> | null = null;

  const cancelDetachTimer = (): void => {
    if (detachTimer !== null) {
      clearImmediate(detachTimer);
      detachTimer = null;
    }
  };

  const detachErrorNow = (): void => {
    if (errorDetached) return;
    errorDetached = true;
    cancelDetachTimer();
    stream.off?.('error', onError);
  };

  const detachErrorIfDrained = (): void => {
    if (serverClosed && !errorDetached && pendingWrites === 0 && !pendingErrorEmit) {
      detachErrorNow();
    }
  };

  const scheduleErrorDetach = (): void => {
    if (!hasEvents || errorDetached || detachTimer !== null) return;
    detachTimer = setImmediate(() => {
      detachTimer = null;
      pendingErrorEmit = false;
      detachErrorIfDrained();
    });
    if (typeof detachTimer.unref === 'function') detachTimer.unref();
  };

  function onError(): void {
    broken = true;
    if (pendingWrites === 0) {
      pendingErrorEmit = false;
      cancelDetachTimer();
    }
    onBroken();
    detachErrorIfDrained();
  }

  function onClose(): void {
    // In Node streams, 'error' always precedes 'close', so no further 'error' can follow.
    broken = true;
    pendingWrites = 0;
    pendingErrorEmit = false;
    stream.off?.('close', onClose);
    detachErrorNow();
    onBroken();
  }

  if (hasEvents) {
    stream.on?.('error', onError);
    stream.on?.('close', onClose);
  }

  return {
    write(response: JsonRpcResponse): void {
      if (broken || stream.destroyed === true || stream.writableEnded === true) {
        broken = true;
        if (hasEvents && stream.destroyed === true) {
          pendingErrorEmit = true;
          scheduleErrorDetach();
        }
        onBroken();
        return;
      }
      const payload = `${JSON.stringify(response)}\n`;
      let tracked = false;
      try {
        if (supportsWriteCallback) {
          pendingWrites += 1;
          tracked = true;
          stream.write(payload, (err) => {
            pendingWrites = Math.max(0, pendingWrites - 1);
            if (err) {
              broken = true;
              // Node invokes write callbacks before emitErrorCloseNT emits 'error' on nextTick.
              pendingErrorEmit = true;
              onBroken();
              scheduleErrorDetach();
              return;
            }
            detachErrorIfDrained();
          });
        } else {
          if (hasEvents) pendingErrorEmit = true;
          stream.write(payload);
          if (hasEvents) scheduleErrorDetach();
        }
      } catch {
        if (tracked) pendingWrites = Math.max(0, pendingWrites - 1);
        broken = true;
        onBroken();
      }
    },
    onServerClosed(): void {
      serverClosed = true;
      if (hasEvents) {
        stream.off?.('close', onClose);
        if (stream.destroyed === true && !broken) {
          pendingErrorEmit = true;
          scheduleErrorDetach();
          return;
        }
        detachErrorIfDrained();
      }
    },
  };
}

function parseRpcLine(line: string): JsonRpcRequest | { readonly parseError: true } | null {
  const trimmed = line.trim();
  if (trimmed.length === 0) return null;
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_RPC_LINE_BYTES) {
    return { parseError: true };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { parseError: true };
  }
  const clean = stripUnsafeKeys(raw);
  if (!isPlainObject(clean) || typeof clean.method !== 'string') {
    return { parseError: true };
  }
  const id = typeof clean.id === 'string' || typeof clean.id === 'number' || clean.id === null ? clean.id : undefined;
  const params = isPlainObject(clean.params) ? clean.params : {};
  return {
    jsonrpc: '2.0',
    id,
    method: clean.method,
    params,
  };
}

export function startStdioRpcServer(options: {
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: WritableTerminalStream;
  readonly handleRequest: JsonRpcHandler;
  readonly onClose?: () => void;
}): StdioRpcServerHandle {
  const { stdin, stdout, handleRequest, onClose } = options;
  const stdinStream = stdin as InspectableReadableStream;
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let oversizedLine = false;
  let stopped = false;

  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const writer = createSafeFrameWriter(stdout, () => close());

  const dispatchLine = (line: string): void => {
    const parsed = parseRpcLine(line);
    if (parsed === null) return;
    if ('parseError' in parsed) {
      writer.write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    if (parsed.id === undefined) {
      // JSON-RPC notification: no response permitted.
      return;
    }
    try {
      const result = handleRequest(parsed.method, parsed.params ?? {}, parsed.id);
      if (isPlainObject(result) && '__rpcError' in result && isPlainObject(result.__rpcError)) {
        const errObj = result.__rpcError;
        writer.write({
          jsonrpc: '2.0',
          id: parsed.id,
          error: {
            code: typeof errObj.code === 'number' ? errObj.code : -32601,
            message: typeof errObj.message === 'string' ? errObj.message : 'Method error',
          },
        });
        return;
      }
      writer.write({ jsonrpc: '2.0', id: parsed.id, result });
    } catch (err) {
      writer.write({
        jsonrpc: '2.0',
        id: parsed.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal error',
        },
      });
    }
  };

  const onData = (chunk: Buffer | string): void => {
    if (stopped) return;
    const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let cursor = 0;
    while (cursor < text.length) {
      if (stopped) return;
      const nlIdx = text.indexOf('\n', cursor);
      if (nlIdx === -1) {
        const tail = text.slice(cursor);
        if (!oversizedLine) {
          if (Buffer.byteLength(buffer, 'utf8') + Buffer.byteLength(tail, 'utf8') > MAX_RPC_LINE_BYTES) {
            buffer = '';
            oversizedLine = true;
          } else {
            buffer += tail;
          }
        }
        break;
      }
      const segment = text.slice(cursor, nlIdx);
      cursor = nlIdx + 1;
      if (oversizedLine) {
        oversizedLine = false;
        buffer = '';
        writer.write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Frame exceeds limit' } });
        continue;
      }
      const fullLine = buffer.length > 0 ? `${buffer}${segment}` : segment;
      buffer = '';
      dispatchLine(fullLine);
    }
  };

  function close(): void {
    if (stopped) return;
    stopped = true;
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    stdin.off('close', onStdinAbort);
    stdin.off('error', onStdinAbort);
    writer.onServerClosed();
    // Undo `resume()` so an open host pipe no longer keeps the process alive.
    if (typeof stdin.pause === 'function') stdin.pause();
    if (typeof stdinStream.unref === 'function') stdinStream.unref();
    onClose?.();
    resolveClosed();
  }

  function onEnd(): void {
    if (!stopped && !oversizedLine) {
      const rem = buffer + decoder.end();
      buffer = '';
      if (rem.trim().length > 0) dispatchLine(rem);
    }
    close();
  }

  function onStdinAbort(): void {
    buffer = '';
    close();
  }

  if (stdinStream.readableEnded === true || stdinStream.destroyed === true) {
    close();
    return { close, closed };
  }

  stdin.on('data', onData);
  stdin.on('end', onEnd);
  stdin.on('close', onStdinAbort);
  stdin.on('error', onStdinAbort);
  if (typeof stdin.resume === 'function') stdin.resume();

  return { close, closed };
}
