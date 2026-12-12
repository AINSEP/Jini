/**
 * @file The settings-route error mapping a host hands the settings HTTP adapter.
 *
 * Shared declaration owner for HTTP Kit and CMS error mappings. Each keeps its existing
 * public type name and its own error response behavior.
 */

export interface SettingsErrorMapping {
  /** Fixed caller-facing copy for this refusal. */
  readonly message?: string;
  /** Matched messages reach callers and must be caller-safe, with no filesystem paths, SQL, secrets or hostnames. */
  readonly matches: (error: unknown) => boolean; readonly status: number; readonly code: string;
}
