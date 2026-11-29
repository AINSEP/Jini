/**
 * The redirect wildcard cap, shared by the redirects domain (create/update and the resolver's bounded
 * dynamic set) and the Trash restore adapter, so neither has to reach into the other's domain.
 */

/** The bounded dynamic (wildcard) set cap (behavior.spec.md §3/§4, OQ-01). */
export const DYNAMIC_SET_LIMIT = 500;

/** Validation / safety failures raised by the redirects chokepoint (re-exported by `redirects/types`). */
export class RedirectValidationError extends Error {}
