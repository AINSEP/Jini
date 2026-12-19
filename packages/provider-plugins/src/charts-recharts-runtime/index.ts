import { createRequire } from 'node:module';
import path from 'node:path';
import type { BundledBrowserProviderApproval } from '@jini-ai/plugins/host';
import type { PluginRuntimeSource } from '@jini-ai/plugins/host/node';

export const RECHARTS_DEFAULT_PROVIDER = 'plugin.recharts';
const PLUGIN_ID = 'charts-recharts';
const CATALOG = '@jini-ai/provider-plugins/catalog';

type RechartsRelease = Pick<BundledBrowserProviderApproval, 'version' | 'integrity'>;
type ResolvePackage = (id: string, options: { paths: string[] }) => string;

/** Compose only a host-reviewed release. The plugin loader verifies the files against the
 * independent pin before admitting browser assets. Include staged desktop roots in searchPaths.
 * If a package or pinned payload is unavailable, omit its provider so UI can render the table.
 */
export function createRechartsRuntimeSource(
  { release, searchPaths }: { readonly release: RechartsRelease; readonly searchPaths: readonly string[] },
  { resolvePackage = createRequire(import.meta.url).resolve }: { resolvePackage?: ResolvePackage } = {},
): { source: PluginRuntimeSource; approval: BundledBrowserProviderApproval } | undefined {
  const root = resolveRechartsRoot({ resolvePackage, searchPaths });
  if (root === undefined) return undefined;
  // The pin is a package version, so it must never resolve out of the provider directory.
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(release.version)) throw new TypeError('Invalid Recharts release version');
  const approval: BundledBrowserProviderApproval = {
    pluginId: PLUGIN_ID, version: release.version, integrity: Object.freeze({ ...release.integrity }),
    browserProviders: [{
      id: RECHARTS_DEFAULT_PROVIDER, kind: 'chart', contractVersion: 1, kinds: ['bar', 'line', 'pie'],
      javascript: 'client/provider.js', stylesheet: 'client/styles.css',
    }],
  };
  const sourceDir = path.join(root, 'plugins', PLUGIN_ID, approval.version);
  return {
    approval,
    source: {
      source: 'built-in', sourceDir, entryPath: path.join(sourceDir, 'server/index.mjs'),
      manifest: {
        id: PLUGIN_ID, name: 'Recharts', version: approval.version, sdkRange: '^0.1.0 || ^1.0.0',
        engine: 1, tier: 'tier-3', capabilities: [], hooks: [], fields: [],
        extensions: { jini: { id: 'jini/charts-recharts' } },
        integrity: approval.integrity, browserProviders: approval.browserProviders,
      },
      // The server entry is deliberately inert. Only retained, verified browser bytes are served.
      importModule: async () => ({ default: { definition: { setup() {} } } }),
    },
  };
}

function resolveRechartsRoot({ resolvePackage, searchPaths }: {
  resolvePackage: ResolvePackage;
  searchPaths: readonly string[];
}): string | undefined {
  try {
    // Resolve the catalog so a stale reviewed version cannot silently select a newer payload.
    return path.dirname(resolvePackage(CATALOG, { paths: [...searchPaths] }));
  } catch (error) {
    // An optional package can be absent. Unexpected resolver failures still surface.
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') return undefined;
    throw error;
  }
}
