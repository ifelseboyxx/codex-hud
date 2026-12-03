import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { startStdioRpcServer } from '../stdio-rpc.ts';

void describe('mcp/stdio-rpc: shutdown and stream lifecycle', () => {
  void it('pauses and unrefs an open stdin stream on close() and stops handling further input', async () => {
    const stdin = new PassThrough();
    let pauseCalls = 0;
    let unrefCalls = 0;
    const origPause = stdin.pause.bind(stdin);
    stdin.pause = () => {
      pauseCalls += 1;
      return origPause();
    };
    const stdinWithUnref = Object.assign(stdin, {
      unref(): void {
        unrefCalls += 1;
      },
    });

    const outChunks: string[] = [];
    let closedCallbackCalls = 0;
    const server = startStdioRpcServer({
      stdin: stdinWithUnref,
      stdout: {
        write(chunk: string): boolean {
          outChunks.push(chunk);
          return true;
        },
      },
      handleRequest: (method) => ({ ok: method }),
      onClose: () => {
        closedCallbackCalls += 1;
      },
    });

    // Positive control: valid request before close produces a JSON-RPC frame.
    stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    assert.equal(outChunks.length, 1);
    assert.deepEqual(JSON.parse(outChunks[0]!.trim()), { jsonrpc: '2.0', id: 1, result: { ok: 'ping' } });

    server.close();
    server.close();
    await server.closed;

    assert.equal(pauseCalls, 1, 'close() must pause stdin once so an open host pipe releases the event loop');
    assert.equal(unrefCalls, 1, 'close() must unref stdin when supported');
    assert.equal(closedCallbackCalls, 1, 'onClose must run exactly once');
    assert.equal(stdin.listenerCount('data'), 0);
    assert.equal(stdin.listenerCount('end'), 0);
    assert.equal(stdin.listenerCount('close'), 0);
    assert.equal(stdin.listenerCount('error'), 0);

    // Subsequent writes after close must not be dispatched.
    stdin.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
    assert.equal(outChunks.length, 1);
  });

  void it('closes cleanly without unhandled errors when stdout emits async EPIPE or closes', async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const outChunks: string[] = [];
    stdout.on('data', (chunk: Buffer) => outChunks.push(chunk.toString('utf8')));

    let closeCalls = 0;
    const server = startStdioRpcServer({
      stdin,
      stdout,
      handleRequest: (method) => ({ ok: method }),
      onClose: () => {
        closeCalls += 1;
      },
    });

    // Positive control: normal request writes a valid JSON-RPC frame to stdout.
    stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    assert.equal(outChunks.length, 1);

    // Emit an async EPIPE-style error on stdout; server must absorb it and close cleanly.
    stdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    await server.closed;
    // Allow the in-flight write callback scheduled by PassThrough to settle before asserting listener cleanup.
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(closeCalls, 1);
    assert.equal(stdin.listenerCount('data'), 0);
    assert.equal(stdout.listenerCount('error'), 0);
    assert.equal(stdout.listenerCount('close'), 0);
  });

  void it('flushes a trailing request on clean stdin EOF but drops partial buffers on abrupt stdin error', async () => {
    // Positive control: clean EOF without trailing newline still dispatches the final frame.
    const cleanIn = new PassThrough();
    const cleanOut: string[] = [];
    const cleanServer = startStdioRpcServer({
      stdin: cleanIn,
      stdout: {
        write(chunk: string): boolean {
          cleanOut.push(chunk);
          return true;
        },
      },
      handleRequest: (method) => ({ ok: method }),
    });
    cleanIn.end('{"jsonrpc":"2.0","id":1,"method":"ping"}');
    await cleanServer.closed;
    assert.equal(cleanOut.length, 1);
    assert.deepEqual(JSON.parse(cleanOut[0]!.trim()), { jsonrpc: '2.0', id: 1, result: { ok: 'ping' } });

    // Negative: stdin error after a partial line must close without dispatching the incomplete buffer.
    const errIn = new PassThrough();
    const errOut: string[] = [];
    let handled = 0;
    const errServer = startStdioRpcServer({
      stdin: errIn,
      stdout: {
        write(chunk: string): boolean {
          errOut.push(chunk);
          return true;
        },
      },
      handleRequest: () => {
        handled += 1;
        return {};
      },
    });
    errIn.write('{"jsonrpc":"2.0","id":2,"method":"ping"}');
    errIn.emit('error', new Error('read ECONNRESET'));
    await errServer.closed;
    assert.equal(handled, 0, 'abrupt stdin error must not dispatch an unterminated buffer');
    assert.equal(errOut.length, 0);
  });

  void it('resolves closed immediately when stdin is already ended before start', async () => {
    const stdin = new PassThrough();
    stdin.end();
    stdin.resume();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stdin.readableEnded, true);

    let onCloseCalls = 0;
    const server = startStdioRpcServer({
      stdin,
      stdout: { write: () => true },
      handleRequest: () => ({}),
      onClose: () => {
        onCloseCalls += 1;
      },
    });
    const outcome = await Promise.race([
      server.closed.then(() => 'closed' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 300).unref()),
    ]);
    assert.equal(outcome, 'closed', 'pre-ended stdin must not hang server.closed');
    assert.equal(onCloseCalls, 1);
  });

  void it('detaches stdout listeners cleanly when stdout.destroy() runs while a write is pending', async () => {
    const stdin = new PassThrough();
    // Low highWaterMark with no reader forces writes to stay pending (backpressured).
    const stdout = new PassThrough({ highWaterMark: 1 });
    const server = startStdioRpcServer({
      stdin,
      stdout,
      handleRequest: (method) => ({ ok: method }),
    });

    // Positive control: server accepts request and writes to stdout.
    stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    // Destroy without an error while the write callback is still pending.
    stdout.destroy();
    await server.closed;
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(stdout.listenerCount('error'), 0, 'non-error stdout.destroy() must not leak error listeners');
    assert.equal(stdout.listenerCount('close'), 0);
    assert.equal(stdin.listenerCount('data'), 0);
  });

  void it('absorbs a nextTick stdout error after stdin EOF even on evented streams without end()', async () => {
    const stdin = new PassThrough();
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const mockStdout = {
      on(event: string, fn: (...args: unknown[]) => void): void {
        const set = listeners.get(event) ?? new Set();
        set.add(fn);
        listeners.set(event, set);
      },
      off(event: string, fn: (...args: unknown[]) => void): void {
        listeners.get(event)?.delete(fn);
      },
      emit(event: string, ...args: unknown[]): boolean {
        const set = listeners.get(event);
        if (!set || set.size === 0) return false;
        for (const fn of Array.from(set)) fn(...args);
        return true;
      },
      write(): boolean {
        process.nextTick(() => {
          const handled = mockStdout.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
          if (!handled) throw new Error('Unhandled error event on mockStdout');
        });
        return false;
      },
    };

    const server = startStdioRpcServer({
      stdin,
      stdout: mockStdout,
      handleRequest: () => ({ ok: true }),
    });
    stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}');
    await server.closed;
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(listeners.get('error')?.size ?? 0, 0);
  });

  void it('absorbs same-tick stdout destroy(err) before write or direct close() without unhandled error', async () => {
    const stdinA = new PassThrough();
    const stdoutA = new PassThrough();
    const outA: string[] = [];
    stdoutA.setEncoding('utf8');
    stdoutA.on('data', (chunk: string) => outA.push(chunk));
    const serverA = startStdioRpcServer({
      stdin: stdinA,
      stdout: stdoutA,
      handleRequest: () => ({ ok: true }),
    });
    // Positive control: healthy request succeeds before destroying stdout.
    stdinA.write('{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
    assert.match(outA.join(''), /"id":0/);

    stdoutA.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    stdinA.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    await serverA.closed;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stdoutA.listenerCount('error'), 0);

    const stdinB = new PassThrough();
    const stdoutB = new PassThrough();
    const outB: string[] = [];
    stdoutB.setEncoding('utf8');
    stdoutB.on('data', (chunk: string) => outB.push(chunk));
    const serverB = startStdioRpcServer({
      stdin: stdinB,
      stdout: stdoutB,
      handleRequest: () => ({ ok: true }),
    });
    stdinB.write('{"jsonrpc":"2.0","id":0,"method":"ping"}\n');
    assert.match(outB.join(''), /"id":0/);

    stdoutB.destroy(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    serverB.close();
    await serverB.closed;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stdoutB.listenerCount('error'), 0);
  });
});
