/** Bundled chart and diagram declarations only. Trust comes from composition, never the manifest. */
import type { BrowserProviderDeclaration, PluginValidationError } from '@jini-ai/core/contracts/site/host-node';
export type { BrowserProviderDeclaration } from '@jini-ai/core/contracts/site/host-node';
import { isNonArrayRecord } from '@jini-ai/core/records';
export interface BrowserProviderAsset {
  readonly path: string;
  readonly digest: string;
  readonly contentType: 'text/javascript' | 'text/css';
  /** A fresh copy of retained verified bytes, never a filesystem read. */
  readBytes(input: Record<string, never>, options?: Record<string, never>): Uint8Array;
}
export interface AdmittedBrowserProvider {
  readonly pluginId: string;
  readonly version: string;
  readonly declaration: BrowserProviderDeclaration;
  readonly assets: readonly BrowserProviderAsset[];
}

/** Portable package-relative paths. Refuse dot segments, URL syntax and alternate separators. */
export function isPluginRelativePath({ path }: { path: string }, _options: Record<string, never> = {}): boolean {
  return path.length > 0 && !/[\\:\u0000-\u001f]/.test(path) && path.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function validProviderKinds({ kinds }: { kinds: unknown }, _options: Record<string, never> = {}): boolean {
  return Array.isArray(kinds) && kinds.length > 0
    && !kinds.some((kind) => typeof kind !== 'string' || kind.trim() === '')
    && new Set(kinds).size === kinds.length;
}

/** Kinds a browser provider may declare; each names its own contract version 1. */
const BROWSER_PROVIDER_KINDS: ReadonlySet<string> = new Set(['chart', 'diagram']);

// Validate an ID against the declarations already seen before recording it.
export function validBrowserProviderId(id: unknown, ids: ReadonlySet<string>): boolean {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9.-]*$/.test(id) && !ids.has(id);
}

// The host admits only known browser provider kinds with their supported ABI version.
export function supportsBrowserProviderContract(kind: unknown, contractVersion: unknown): boolean {
  return typeof kind === 'string' && BROWSER_PROVIDER_KINDS.has(kind) && contractVersion === 1;
}

function validateBrowserProviderDeclaration(
  { provider, ids }: { provider: Record<string, unknown>; ids: Set<string> },
  _options: Record<string, never> = {},
): string[] {
  const errors: string[] = [];
  if (Object.keys(provider).some((key) => !['id', 'kind', 'contractVersion', 'kinds', 'javascript', 'stylesheet', 'label', 'default'].includes(key))) errors.push('Unknown browser provider field.');
  if (!validBrowserProviderId(provider.id, ids)) errors.push('Browser provider id must be unique and non-empty.');
  if (typeof provider.id === 'string') ids.add(provider.id);
  if (!supportsBrowserProviderContract(provider.kind, provider.contractVersion)) {
    // Chart keeps the established message (its tests and operators know it); a diagram names itself.
    errors.push(provider.kind === 'diagram' ? 'Only diagram contractVersion 1 is supported.' : 'Only chart contractVersion 1 is supported.');
  }
  if (!validProviderKinds({ kinds: provider.kinds })) errors.push(`${provider.kind === 'diagram' ? 'Diagram' : 'Chart'} kinds must be unique non-empty strings.`);
  return errors;
}

function validProviderLabel(label: unknown): boolean {
  return typeof label === 'string' && label.trim().length > 0 && label.length <= 128 && !/[\x00-\x1f\x7f]/.test(label);
}

function validatePresentation({ label, default: preferred }: Record<string, unknown>): string[] {
  const errors: string[] = [];
  // Keep display metadata suitable for a single label and require explicit boolean preference.
  if (label !== undefined && !validProviderLabel(label)) {
    errors.push('Browser provider label must be a non-empty single line of at most 128 characters.');
  }
  if (preferred !== undefined && typeof preferred !== 'boolean') errors.push('Browser provider default must be a boolean.');
  return errors;
}

/** A plugin-relative `client/` file of the expected type whose bytes the integrity map covers. */
function isDigestCoveredClientAsset(
  { file, suffix, integrity }: { file: unknown; suffix: RegExp; integrity: Readonly<Record<string, unknown>> },
): boolean {
  if (typeof file !== 'string' || !file.startsWith('client/')) return false;
  const shapeValid = isPluginRelativePath({ path: file }) && suffix.test(file);
  return shapeValid && /^sha256-[0-9a-f]{64}$/.test(String(integrity[file]));
}

function validateBrowserProviderAssets(
  { provider, integrity }: { provider: Record<string, unknown>; integrity: Readonly<Record<string, unknown>> },
  _options: Record<string, never> = {},
): string[] {
  const errors: string[] = [];
  for (const [key, suffix] of [['javascript', /\.(?:m?js)$/], ['stylesheet', /\.css$/]] as const) {
    const file = provider[key];
    if (key === 'stylesheet' && file === undefined) continue;
    if (!isDigestCoveredClientAsset({ file, suffix, integrity })) errors.push(`Browser provider ${key} must name a digest-covered client asset.`);
  }
  return errors;
}

/** Collect static declaration errors; admission additionally requires compiled-in host pins.
 * @example validateBrowserProviders({ browserProviders, integrity })
 */
export function validateBrowserProviders(
  { browserProviders, integrity }: { browserProviders: unknown; integrity: Readonly<Record<string, unknown>> },
  _options: Record<string, never> = {},
): readonly PluginValidationError[] {
  if (browserProviders === undefined) return [];
  const errors: PluginValidationError[] = [];
  const invalid = (message: string): void => { errors.push({ code: 'BROWSER_PROVIDER_INVALID', file: null, message }); };
  if (!Array.isArray(browserProviders)) { invalid('browserProviders must be a list.'); return errors; }
  const ids = new Set<string>();
  for (const value of browserProviders) {
    if (!isNonArrayRecord({ value })) { invalid('Browser provider must be an object.'); continue; }
    const provider = value as Record<string, unknown>;
    validateBrowserProviderDeclaration({ provider, ids }).forEach(invalid);
    validateBrowserProviderAssets({ provider, integrity }).forEach(invalid);
    validatePresentation(provider).forEach(invalid);
  }
  return errors;
}
