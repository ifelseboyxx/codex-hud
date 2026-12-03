#!/usr/bin/env node
import { isSupportedNodeVersion, NODE_RANGE_LABEL } from './domain/guards.ts';
import { awaitMcpServerWithSignals, createMcpStatuslineServer } from './mcp/statusline-server.ts';
import { isMainEntry } from './platform/main-entry.ts';
import { createRuntimeContext } from './platform/runtime-context.ts';

if (isMainEntry(import.meta.url)) {
  if (!isSupportedNodeVersion(process.versions.node)) {
    process.stderr.write(`codex-hud-mcp requires Node ${NODE_RANGE_LABEL} (found ${process.versions.node})\n`);
    process.exitCode = 1;
  } else {
    const ctx = createRuntimeContext();
    const server = createMcpStatuslineServer(ctx);
    void awaitMcpServerWithSignals(server);
  }
}
