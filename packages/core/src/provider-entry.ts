/** Universal module contracts. The registry definition owns the id. */
export {
  defineProviderEntry, MissingProviderPeerError, ProviderRejection,
  type ProviderEntry, type ProviderLoadOptions,
} from './provider-entry/entry.js';
export { selectProvider, type SelectProviderOptions } from './provider-entry/select.js';
export { createProviderIdAliases, type ProviderIdAliases } from './provider-entry/aliases.js';
export { invokeProvider, type ProviderHooks, type ProviderSpan } from './provider-entry/invoke.js';
