import type { ProviderIdAliases } from './aliases.js';
import {
  providerOk, providerRejected, type ProviderContext, type ProviderRegistry, type ProviderResult, type RegisteredProvider,
} from '../provider-registry.js';
import type { ProviderEntry } from './entry.js';

export interface SelectProviderOptions<Entry extends ProviderEntry<unknown>> {
  readonly aliases?: ProviderIdAliases;
  readonly explicitId?: string;
  readonly settingId?: string;
  readonly credentialsPresent?: ReadonlySet<string> | ((key: string, providerId: string) => boolean);
  readonly request?: unknown;
  /** Pass a host context to call isAvailable, or supply a host-specific probe. */
  readonly probe?: ProviderContext | ((candidate: RegisteredProvider<Entry>) => Promise<ProviderResult<true>>);
  readonly allowAutoRemote?: boolean;
}

function eligibilityRefusal<Entry extends ProviderEntry<unknown>>(
  entry: Entry, id: string, contract: string, options: SelectProviderOptions<Entry>,
  credentialsPresent: SelectProviderOptions<Entry>['credentialsPresent'], fallback: boolean,
): ProviderResult<never> | undefined {
  if (fallback && !options.allowAutoRemote && (entry.remote || entry.paid)) {
    return providerRejected({ code: 'forbidden', message: 'Automatic remote or paid selection is disabled.' });
  }
  if (entry.contract !== contract) {
    return providerRejected({ code: 'invalid_request', message: 'Provider contract mismatch.' });
  }
  const missing = entry.credentialKeys.filter(key => !(typeof credentialsPresent === 'function'
    ? credentialsPresent(key, id) : credentialsPresent?.has(key)));
  if (missing.length) {
    return providerRejected({ code: 'not_configured', message: `Missing credentials for ${id}: ${missing.join(', ')}.` });
  }
  if (entry.supports && entry.supports(options.request) !== true) {
    return providerRejected({ code: 'unsupported', message: `Provider ${id} does not support this request.` });
  }
  return undefined;
}

function availabilityRefusal(result: ProviderResult<true> | undefined, id: string): ProviderResult<never> | undefined {
  if (result?.status === 'rejected') return result;
  if (result?.status !== 'ok' || result.value !== true) {
    return providerRejected({ code: 'provider_error', message: `Could not confirm availability of ${id}.` });
  }
  return undefined;
}

async function checkCandidate<Entry extends ProviderEntry<unknown>>(
  candidate: RegisteredProvider<Entry>, contract: string, options: SelectProviderOptions<Entry>, fallback = false,
): Promise<ProviderResult<RegisteredProvider<Entry>>> {
  const { id } = candidate;
  const { credentialsPresent, probe } = options;
  try {
    const entry = candidate.provider;
    const refusal = eligibilityRefusal(entry, id, contract, options, credentialsPresent, fallback);
    if (refusal) return refusal;
    if (probe && (typeof probe === 'function' || entry.isAvailable)) {
      const result = typeof probe === 'function' ? await probe(candidate) : await entry.isAvailable?.(probe);
      const refusal = availabilityRefusal(result, id);
      if (refusal) return refusal;
    }
    return providerOk({ value: candidate });
  } catch {
    // Selection runs before any operation. A failed availability check is a definite refusal to dispatch.
    return providerRejected({ code: 'provider_error', message: `Could not check provider ${id}.` });
  }
}

function actionableRefusal<Entry>(
  result: Exclude<ProviderResult<Entry>, { status: 'ok' }>,
): ProviderResult<Entry> | undefined {
  return result.error.code === 'not_configured' || result.error.code === 'unsupported' ? result : undefined;
}

async function selectAutomaticProvider<Entry extends ProviderEntry<unknown>>(
  registry: ProviderRegistry<Entry>, options: SelectProviderOptions<Entry>,
): Promise<ProviderResult<RegisteredProvider<Entry>>> {
  // Preserve the preferred actionable reason when no candidate works.
  let refusal: ProviderResult<RegisteredProvider<Entry>> | undefined;
  const preferred = registry.getDefault();
  if (preferred) {
    const result = await checkCandidate(preferred, registry.contract, options);
    if (result.status === 'ok') return result;
    refusal = actionableRefusal(result);
  }
  for (const candidate of registry.list()) {
    if (candidate.id === preferred?.id) continue;
    const result = await checkCandidate(candidate, registry.contract, options, true);
    if (result.status === 'ok') return result;
    const actionable = actionableRefusal(result);
    refusal ??= actionable;
  }
  return refusal ?? providerRejected({ code: 'not_configured', message: 'No suitable provider is available.' });
}

/** Select without loading adapters. A configured choice is binding, a default is a preference. */
export async function selectProvider<Entry extends ProviderEntry<unknown>>(
  registry: ProviderRegistry<Entry>, options: SelectProviderOptions<Entry> = {},
): Promise<ProviderResult<RegisteredProvider<Entry>>> {
  const id = options.explicitId ?? options.settingId;
  if (id !== undefined) {
    const candidate = registry.get({ id: options.aliases?.resolve(id) ?? id });
    return candidate ? checkCandidate(candidate, registry.contract, options)
      : providerRejected({ code: 'not_found', message: 'The selected provider is not registered.' });
  }
  return selectAutomaticProvider(registry, options);
}
