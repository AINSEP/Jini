import ts from 'typescript';
import { runtimeImportReferences } from '../../packages/devops/src/packaging/electron/typescript.js';
import type { WorkspaceManifest } from './packed-install-dependencies.js';
import { PackedInstallFailure, safeExport } from './packed-install-diagnostics.js';

function declaredImports({ manifest }: { manifest: WorkspaceManifest }, _optional = {}): ReadonlySet<string> {
  return new Set([manifest.name, ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]);
}

function undeclaredSibling(
  { file, source, declared }: { file: string; source: string; declared: ReadonlySet<string> }, _optional = {},
): string | undefined {
  if (!source.includes('@jini-ai/')) return undefined;
  for (const ref of runtimeImportReferences({ compiler: ts, file, source })) {
    if (ref.typeOnly) continue;
    const name = /^(@jini-ai\/[\w.-]+)(?:\/|$)/u.exec(ref.specifier)?.[1];
    if (name && !declared.has(name)) return name;
  }
  return undefined;
}

/** Check the importing archive's declarations before npm hoisting can hide a missing dependency. */
export function assertPackedSiblingImports(
  { manifest, packedPaths, readSource }: {
    manifest: WorkspaceManifest; packedPaths: readonly string[]; readSource: (file: string) => string;
  }, _optional = {},
): void {
  const declared = declaredImports({ manifest });
  for (const file of packedPaths) {
    if (!file.startsWith('package/') || !/\.[cm]?js$/u.test(file)) continue;
    const missing = undeclaredSibling({ file, source: readSource(file), declared });
    if (!missing) continue;
    const detail = `${safeExport({ value: './' + file.slice('package/'.length) })} imports ${missing} without a direct dependency or peer`;
    throw new PackedInstallFailure({ code: 'UNDECLARED_SIBLING_IMPORT', detail });
  }
}
