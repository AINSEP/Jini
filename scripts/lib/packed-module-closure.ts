import { posix } from 'node:path';
import ts from 'typescript';
import { packedExportPaths } from './packed-exports.js';

interface PackedModuleInput {
  manifest: { readonly name?: string; readonly exports?: unknown; readonly type?: unknown };
  packedPaths: readonly string[];
  readFile: (required: { path: string }) => string;
}

function declarationCandidates({ path }: { path: string }): string[] {
  if (/\.d\.[cm]?ts$/.test(path)) return [path];
  if (/\.[cm]?js$/.test(path)) return [path.replace(/\.([cm]?)js$/, '.d.$1ts')];
  return [`${path}.d.ts`, `${path}/index.d.ts`, path];
}

function runtimeCandidates({ path, commonJs }: { path: string; commonJs: boolean }): string[] {
  if (!commonJs) return [path];
  return [path, `${path}.js`, `${path}.json`, `${path}.node`, `${path}/index.js`, `${path}/index.json`];
}

function packedImportPath({ from, specifier, files, name, commonJs }: {
  from: string; specifier: string; files: ReadonlySet<string>; name: string; commonJs: boolean;
}): string {
  const path = posix.normalize(posix.join(posix.dirname(from), specifier));
  const declaration = /\.d\.[cm]?ts$/.test(from);
  const candidates = declaration ? declarationCandidates({ path }) : runtimeCandidates({ path, commonJs });
  const target = candidates.find(candidate => files.has(candidate));
  if (target) return target;
  const kind = declaration ? 'declaration' : 'file';
  throw new Error(`${name}: ${from} imports missing packed ${kind} ${specifier}`);
}

/** Prove literal relative imports reachable from every export exist in the tarball itself.
 * Runtime files and declarations have separate resolution: a shipped JS file cannot hide a
 * missing declaration, and a declaration cannot hide a missing lazy runtime import. Bare imports
 * belong to the downstream install/runtime canary; this check never resolves into the checkout.
 */
export function assertPackedModuleClosure(
  { manifest, packedPaths, readFile }: PackedModuleInput, _options: Record<string, never> = {},
): void {
  const files = new Set(packedPaths.filter(path => path && !path.endsWith('/'))
    .map(path => path.replace(/^\.\//, '').replace(/^package\//, '')));
  const pending = packedExportPaths({ manifest, packedPaths });
  const visited = new Set<string>();
  for (let index = 0; index < pending.length; index++) {
    const path = pending[index]!;
    if (visited.has(path)) continue;
    visited.add(path);
    if (!/\.(?:[cm]?js|[cm]?ts)$/.test(path)) continue;
    const info = ts.preProcessFile(readFile({ path }), true, true);
    const imports = info.importedFiles.map(reference => reference.fileName).filter(name => name.startsWith('.'));
    const references = info.referencedFiles.map(reference =>
      reference.fileName.startsWith('.') ? reference.fileName : `./${reference.fileName}`);
    const commonJs = path.endsWith('.cjs') || (path.endsWith('.js') && manifest.type !== 'module');
    for (const specifier of [...imports, ...references]) {
      pending.push(packedImportPath({ from: path, specifier, commonJs,
        files, name: manifest.name ?? 'packed package' }));
    }
  }
}
