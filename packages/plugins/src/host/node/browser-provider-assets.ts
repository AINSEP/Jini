import type { PluginManifestReadOptions } from "../plugin-format.js";
/** Retained byte admission extends the ordered loader; no second activation or trust store. */
import { snapshotSitePluginPackage } from './install.js';
import { verifyPluginSnapshotIntegrity } from './module-snapshot.js';
import { validateBrowserProviders, type AdmittedBrowserProvider, type BrowserProviderAsset } from '../browser-providers.js';
import type { PluginManifest } from '../manifest.js';
import type { PluginDiscoveryRecord } from '../discovery-types.js';
import type { BundledBrowserProviderApproval } from '../ports.js';

export type BrowserProviderAdmissionResult =
  | { readonly admitted: true; readonly providers: readonly AdmittedBrowserProvider[] }
  | { readonly admitted: false; readonly reason: 'BROWSER_PROVIDER_INVALID' | 'INTEGRITY_FAILED' };

/** A closure retains its own copy; neither the returned metadata nor a caller's bytes can mutate it. */
function retainedAsset(path: string, bytes: Uint8Array, digest: string, contentType: BrowserProviderAsset['contentType']): BrowserProviderAsset {
  const retained = Uint8Array.from(bytes);
  return Object.freeze({ path, digest, contentType, readBytes: (_input: Record<string, never>, _options: Record<string, never> = {}) => retained.slice() });
}

/** Verify and retain the browser assets declared by an installed provider. */
export async function admitBrowserProviderAssets(
  { record, manifest, pluginRoot, approvals = [] }: { record: PluginDiscoveryRecord; manifest: PluginManifest; pluginRoot: string; approvals?: readonly BundledBrowserProviderApproval[] },
  options: PluginManifestReadOptions = {},
): Promise<BrowserProviderAdmissionResult> {
  if (validateBrowserProviders({ browserProviders: manifest.browserProviders, integrity: manifest.integrity }).length) return { admitted: false, reason: 'BROWSER_PROVIDER_INVALID' };
  // Host-supplied pins can independently verify built-in bytes without being required for install.
  const pin = approvals.find(entry => record.source === 'built-in' && entry.pluginId === record.id && entry.version === manifest.version);
  const integrity = pin?.integrity ?? manifest.integrity;
  if (Object.keys(manifest.integrity).length !== Object.keys(integrity).length || Object.entries(integrity).some(([file, digest]) => manifest.integrity[file] !== digest)) return { admitted: false, reason: 'INTEGRITY_FAILED' };
  try {
    const files = await snapshotSitePluginPackage({ sourceDir: pluginRoot });
    verifyPluginSnapshotIntegrity({ files, integrity }, options);
    const providers = (manifest.browserProviders ?? []).map((declaration): AdmittedBrowserProvider => {
      const paths = [declaration.javascript, ...(declaration.stylesheet ? [declaration.stylesheet] : [])];
      const assets = paths.map((file) => retainedAsset(file, files.get(file)!, integrity[file]!, file.endsWith('.css') ? 'text/css' : 'text/javascript'));
      return Object.freeze({ pluginId: record.id, version: manifest.version,
        declaration: Object.freeze({ ...declaration, kinds: Object.freeze([...declaration.kinds]) }), assets: Object.freeze(assets) });
    });
    return { admitted: true, providers: Object.freeze(providers) };
  } catch {
    return { admitted: false, reason: 'INTEGRITY_FAILED' };
  }
}
