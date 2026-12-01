/** Core owns the neutral consent state; these type-only dependencies erase from the standalone browser adapter.
 * Adapter-specific members remain pinned to the consent domain by the two-way drift guard. */
import type { ConsentState, Contribution, Optional } from '@jini-ai/core/contracts/site/cookie-consent';
export type { ConsentState, RawContribution } from '@jini-ai/core/contracts/site/cookie-consent';

export interface StoragePrefixes { cookies?: readonly string[]; local?: readonly string[] }
/** The shape of the consent client's `purgeStorage`, which the client hands to every adapter call. */
export type PurgeStorage = (required: { doc: Document; storage: StoragePrefixes }, optional?: object) => void;
/** revoke() true = fully stopped; false or missing = the page reloads to be clean. */
export interface Revoker { revoke?(): boolean | Promise<boolean> }
export interface GrantInput<C> { config: C; state: ConsentState; signal: AbortSignal; purge: PurgeStorage }
export interface ConsentAdapter<C = unknown> extends Contribution<'consent-adapter'> {
  category: Optional;
  supportsAnonymous?: true;
  config?: C;
  storage?: StoragePrefixes;
  grant(required: GrantInput<C>, optional?: object): Promise<Revoker | null> | Revoker | null;
  onState?(required: { state: ConsentState; purge: PurgeStorage }, optional?: object): void;
}
/** Page-config form: `src` is imported on grant, or for cleanup when off and supportsAnonymous. */
export interface LazyAdapter extends Contribution<'consent-adapter'> {
  category: Optional; src: string; config?: unknown; storage?: StoragePrefixes;
  supportsAnonymous?: true;
}
