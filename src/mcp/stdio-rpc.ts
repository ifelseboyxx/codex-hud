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

function writeRpcFrame(stdout: WritableTerminalStream, response: JsonRpcResponse): void {
  try {
    stdout.write(`${JSON.stringify(response)}\n`);
  } catch {
    // Ignore EPIPE on abrupt host shutdown.
  }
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
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  let oversizedLine = false;
  let stopped = false;

  let resolveClosed: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const dispatchLine = (line: string): void => {
    const parsed = parseRpcLine(line);
    if (parsed === null) return;
    if ('parseError' in parsed) {
      writeRpcFrame(stdout, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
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
        writeRpcFrame(stdout, {
          jsonrpc: '2.0',
          id: parsed.id,
          error: {
            code: typeof errObj.code === 'number' ? errObj.code : -32601,
            message: typeof errObj.message === 'string' ? errObj.message : 'Method error',
          },
        });
        return;
      }
      writeRpcFrame(stdout, { jsonrpc: '2.0', id: parsed.id, result });
    } catch (err) {
      writeRpcFrame(stdout, {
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
        writeRpcFrame(stdout, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Frame exceeds limit' } });
        continue;
      }
      const fullLine = buffer.length > 0 ? `${buffer}${segment}` : segment;
      buffer = '';
      dispatchLine(fullLine);
    }
  };

  const close = (): void => {
    if (stopped) return;
    stopped = true;
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    stdin.off('close', onEnd);
    stdin.off('error', onEnd);
    onClose?.();
    resolveClosed();
  };

  const onEnd = (): void => {
    if (!stopped && !oversizedLine) {
      const rem = buffer + decoder.end();
      buffer = '';
      if (rem.trim().length > 0) dispatchLine(rem);
    }
    close();
  };

  stdin.on('data', onData);
  stdin.on('end', onEnd);
  stdin.on('close', onEnd);
  stdin.on('error', onEnd);
  if (typeof stdin.resume === 'function') stdin.resume();

  return { close, closed };
}
