import { ProviderRegistryError, type ProviderContext, type ProviderRejectedCode, type ProviderResult } from '../provider-registry.js';
import { resourcePort, type DescriptorFor, type PortDescriptor } from './ports.js';

export interface ProviderLoadOptions { readonly signal?: AbortSignal }

export interface ProviderEntry<Port, Capability extends string = string> {
  readonly contract: string;
  readonly port: PortDescriptor;
  readonly version: number;
  readonly capabilities: readonly Capability[];
  readonly credentialKeys: readonly string[];
  readonly remote?: boolean;
  readonly paid?: boolean;
  supports?(request: unknown): boolean;
  isAvailable?(ctx: ProviderContext): Promise<ProviderResult<true>>;
  load(opts: ProviderLoadOptions): Promise<Port>;
  dispose?(): Promise<void>;
}

/** Only throw this for a definitive refusal. The message must be safe to show to callers. */
export class ProviderRejection extends Error {
  constructor(readonly code: ProviderRejectedCode, message: string) {
    super(message);
    this.name = 'ProviderRejection';
  }
}

export class MissingProviderPeerError extends ProviderRejection {
  constructor(readonly packageName: string) {
    super('not_configured', `Install ${packageName} to use this provider.`);
    this.name = 'MissingProviderPeerError';
  }
}

function loadError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const code = 'code' in error ? error.code : undefined;
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return error;
  // Only bare package names. Don't suggest installing a relative path or echo the import stack.
  const name = /^Cannot find (?:package|module) ['"]((?:@[\w.-]+\/)?[\w][\w.-]*)(?:\/[^'"]*)?['"]/.exec(error.message)?.[1];
  return name ? new MissingProviderPeerError(name) : error;
}

function validNames(names: readonly string[]): boolean {
  return Array.isArray(names) && new Set(names).size === names.length
    && Array.from(names).every(name => typeof name === 'string' && name.trim() !== '' && name === name.trim());
}

function sameMethods(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && expected.every(name => actual.includes(name));
}

function invalid(field: string): never {
  throw new ProviderRegistryError({ code: 'invalid_provider', message: `Invalid provider entry ${field}.` });
}

function validatePort(port: PortDescriptor): void {
  if (port?.kind !== 'operation' && port?.kind !== 'resource') invalid('port');
  if (!validNames(port.methods) || !port.methods.length) invalid('port.methods');
  if (port.kind === 'resource' && !sameMethods(port.methods, resourcePort.methods)) invalid('port.methods');
}

function validateOptionalFields(entry: ProviderEntry<unknown>): void {
  for (const field of ['supports', 'isAvailable', 'dispose'] as const) {
    if (entry[field] !== undefined && typeof entry[field] !== 'function') invalid(field);
  }
  for (const field of ['remote', 'paid'] as const) {
    if (entry[field] !== undefined && typeof entry[field] !== 'boolean') invalid(field);
  }
}

// The registry checks the definition id for both core and plugin registrations.
function validate(entry: ProviderEntry<unknown>): void {
  if (typeof entry?.contract !== 'string' || !entry.contract.trim()) invalid('contract');
  validatePort(entry.port);
  if (!Number.isSafeInteger(entry.version) || entry.version < 1) invalid('version');
  if (!validNames(entry.capabilities)) invalid('capabilities');
  if (!validNames(entry.credentialKeys)) invalid('credentialKeys');
  if (typeof entry.load !== 'function') invalid('load');
  validateOptionalFields(entry);
}

function snapshot(port: PortDescriptor): PortDescriptor {
  return port.kind === 'resource' ? resourcePort : Object.freeze({
    kind: port.kind, methods: Object.freeze([...port.methods]),
  });
}

/** Pair with createProviderRegistry, which validates the id and handles plugin refusals.
 * The host owns the method list. A contribution cannot substitute a shorter one. */
export function providerEntryValidator(expected: { contract: string; port: PortDescriptor }) {
  const { contract } = expected;
  const port = snapshot(expected.port);
  return ({ provider }: { provider: ProviderEntry<unknown> }): string | undefined => {
    validate(provider);
    if (provider.contract !== contract || provider.port.kind !== port.kind
      || !sameMethods(provider.port.methods, port.methods)) {
      return 'Provider port mismatch.';
    }
    return undefined;
  };
}

export function checkMethods<Port>(port: Port, descriptor: PortDescriptor): Port {
  for (const name of descriptor.methods) {
    if (typeof port !== 'object' || port === null || typeof Reflect.get(port, name) !== 'function') {
      throw new ProviderRegistryError({ code: 'invalid_provider', message: `Missing provider method ${name}.` });
    }
  }
  return port;
}

/** Stop waiting even if an adapter ignores its signal. Always observe late rejection. */
export async function abortable<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (!signal) return work();
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([cancelled, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    })]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** Snapshot metadata and share one lazy initialization. A failed attempt releases the cache. */
export function defineProviderEntry<Port, Capability extends string = string>(
  entry: ProviderEntry<Port, Capability> & { readonly port: DescriptorFor<Port> },
): ProviderEntry<Port, Capability> {
  validate(entry);
  const port = snapshot(entry.port);
  let loaded: Promise<Port> | undefined;
  const load = entry.load.bind(entry);
  return Object.freeze({
    contract: entry.contract, port,
    version: entry.version,
    ...(entry.remote === undefined ? {} : { remote: entry.remote }),
    ...(entry.paid === undefined ? {} : { paid: entry.paid }),
    ...(entry.supports && { supports: entry.supports.bind(entry) }),
    ...(entry.isAvailable && { isAvailable: entry.isAvailable.bind(entry) }),
    ...(entry.dispose && { dispose: entry.dispose.bind(entry) }),
    capabilities: Object.freeze([...entry.capabilities]),
    credentialKeys: Object.freeze([...entry.credentialKeys]),
    load(opts: ProviderLoadOptions = {}) {
      if (opts.signal?.aborted) return Promise.reject(opts.signal.reason);
      // As in deferObjectStore, return the actual shared promise. The first caller owns initialization.
      loaded ??= abortable(opts.signal, () => load(opts)).then(value => checkMethods(value, port)).catch((error: unknown) => {
        loaded = undefined;
        throw loadError(error);
      });
      return loaded;
    },
  });
}
