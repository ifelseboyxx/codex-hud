export type SrcArchLayer = 'domain' | 'platform' | 'collectors' | 'render' | 'mcp' | 'cli' | 'entrypoints';

export const FORBIDDEN_PURE_RUNTIME_BUILTINS: ReadonlySet<string> = new Set([
  'node:child_process',
  'child_process',
  'node:sqlite',
  'sqlite',
  'node:fs',
  'fs',
  'node:fs/promises',
  'fs/promises',
  'node:os',
  'os',
]);

const ENTRYPOINT_FILES: ReadonlySet<string> = new Set(['src/cli-entry.ts', 'src/mcp-entry.ts', 'src/index.ts']);

const ALLOWED_LAYER_TARGETS: Readonly<Record<SrcArchLayer, ReadonlySet<SrcArchLayer>>> = {
  domain: new Set<SrcArchLayer>(['domain']),
  platform: new Set<SrcArchLayer>(['domain', 'platform']),
  render: new Set<SrcArchLayer>(['domain', 'render']),
  collectors: new Set<SrcArchLayer>(['domain', 'platform', 'collectors']),
  mcp: new Set<SrcArchLayer>(['domain', 'platform', 'collectors', 'render', 'mcp']),
  cli: new Set<SrcArchLayer>(['domain', 'platform', 'collectors', 'render', 'cli']),
  entrypoints: new Set<SrcArchLayer>(['domain', 'platform', 'collectors', 'render', 'mcp', 'cli', 'entrypoints']),
};

export interface SrcModuleGraphNode {
  readonly allDeps: Set<string>;
  readonly runtimeDeps: Set<string>;
  readonly runtimeBuiltins: Set<string>;
}

export function classifySrcLayer(relPosix: string): SrcArchLayer | null {
  if (!relPosix.startsWith('src/') || relPosix.includes('/__tests__/')) {
    return null;
  }
  if (ENTRYPOINT_FILES.has(relPosix)) return 'entrypoints';
  if (relPosix.startsWith('src/domain/')) return 'domain';
  if (relPosix.startsWith('src/platform/')) return 'platform';
  if (relPosix.startsWith('src/collectors/')) return 'collectors';
  if (relPosix.startsWith('src/render/')) return 'render';
  if (relPosix.startsWith('src/mcp/')) return 'mcp';
  if (relPosix.startsWith('src/cli/')) return 'cli';
  return null;
}

export function isUnclassifiedProdSrcFile(relPosix: string): boolean {
  return relPosix.startsWith('src/') && !relPosix.includes('/__tests__/') && classifySrcLayer(relPosix) === null;
}

export function isAllowedLayerEdge(fromLayer: SrcArchLayer, toLayer: SrcArchLayer): boolean {
  return ALLOWED_LAYER_TARGETS[fromLayer].has(toLayer);
}

export function isPureLayer(layer: SrcArchLayer | null): boolean {
  return layer === 'domain' || layer === 'render';
}

export function findLayerMatrixErrors(nodes: ReadonlyMap<string, SrcModuleGraphNode>): string[] {
  const errors: string[] = [];
  for (const from of [...nodes.keys()].sort()) {
    const fromLayer = classifySrcLayer(from);
    if (fromLayer === null) continue;
    const node = nodes.get(from);
    if (!node) continue;
    if (isPureLayer(fromLayer)) {
      for (const builtin of [...node.runtimeBuiltins].sort()) {
        if (FORBIDDEN_PURE_RUNTIME_BUILTINS.has(builtin)) {
          errors.push(`${from} (${fromLayer}): forbidden runtime builtin '${builtin}'`);
        }
      }
    }
    for (const to of [...node.allDeps].sort()) {
      const toLayer = classifySrcLayer(to);
      if (toLayer === null) continue;
      if (!isAllowedLayerEdge(fromLayer, toLayer)) {
        errors.push(`${from} (${fromLayer}): forbidden layer import -> ${to} (${toLayer})`);
      }
    }
  }
  return errors;
}

export function findTransitivePurityErrors(nodes: ReadonlyMap<string, SrcModuleGraphNode>): string[] {
  const errors: string[] = [];
  const roots = [...nodes.keys()].filter((rel) => isPureLayer(classifySrcLayer(rel))).sort();

  for (const root of roots) {
    const rootLayer = classifySrcLayer(root);
    const parent = new Map<string, string | null>([[root, null]]);
    const queue: string[] = [root];
    const reported = new Set<string>();

    const tracePath = (end: string): string => {
      const chain: string[] = [end];
      let cur = parent.get(end) ?? null;
      while (cur !== null) {
        chain.push(cur);
        cur = parent.get(cur) ?? null;
      }
      return chain.reverse().join(' -> ');
    };

    const isAllowedTarget = (target: string): boolean => {
      if (target === root) return true;
      const targetLayer = classifySrcLayer(target);
      if (rootLayer === 'domain') return targetLayer === 'domain';
      return targetLayer === 'domain' || targetLayer === 'render';
    };

    while (queue.length > 0) {
      const cur = queue.shift();
      if (cur === undefined) continue;
      const node = nodes.get(cur);
      if (!node) continue;

      for (const builtin of [...node.runtimeBuiltins].sort()) {
        if (!FORBIDDEN_PURE_RUNTIME_BUILTINS.has(builtin)) continue;
        const key = `builtin:${cur}:${builtin}`;
        if (reported.has(key)) continue;
        reported.add(key);
        errors.push(`${root}: pure ${rootLayer} closure reaches forbidden builtin '${builtin}' via ${tracePath(cur)}`);
      }

      for (const dep of [...node.runtimeDeps].sort()) {
        if (!isAllowedTarget(dep)) {
          const key = `target:${dep}`;
          if (!reported.has(key)) {
            reported.add(key);
            errors.push(
              `${root}: pure ${rootLayer} closure reaches impure module '${dep}' via ${tracePath(cur)} -> ${dep}`,
            );
          }
          continue;
        }
        if (!parent.has(dep)) {
          parent.set(dep, cur);
          queue.push(dep);
        }
      }
    }
  }
  return errors;
}

export function findDependencyCycleErrors(nodes: ReadonlyMap<string, SrcModuleGraphNode>): string[] {
  const sortedKeys = [...nodes.keys()].sort();
  let nextIndex = 0;
  const indices = new Map<string, number>();
  const lowlinks = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, nextIndex);
    lowlinks.set(v, nextIndex);
    nextIndex += 1;
    stack.push(v);
    onStack.add(v);

    const deps = [...(nodes.get(v)?.allDeps ?? [])].filter((d) => nodes.has(d)).sort();
    for (const w of deps) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlinks.set(v, Math.min(lowlinks.get(v)!, lowlinks.get(w)!));
      } else if (onStack.has(w)) {
        lowlinks.set(v, Math.min(lowlinks.get(v)!, indices.get(w)!));
      }
    }

    if (lowlinks.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1) {
        sccs.push(comp.sort());
      } else if (comp.length === 1 && nodes.get(v)?.allDeps.has(v)) {
        sccs.push([v, v]);
      }
    }
  };

  for (const key of sortedKeys) {
    if (!indices.has(key)) {
      strongConnect(key);
    }
  }

  return sccs
    .sort((a, b) => (a[0] ?? '').localeCompare(b[0] ?? ''))
    .map((comp) => `circular dependency detected across src/ modules: ${comp.join(' <-> ')}`);
}
