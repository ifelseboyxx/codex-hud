import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { realpathStrictSync } from './safe-path.ts';

function safeRealpath(filePath: string): string {
  return realpathStrictSync(filePath) ?? path.resolve(filePath);
}

export function isMainEntry(metaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) {
    return false;
  }
  return safeRealpath(fileURLToPath(metaUrl)) === safeRealpath(argv1);
}
