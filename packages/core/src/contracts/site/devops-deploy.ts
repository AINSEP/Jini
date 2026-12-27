/**
 * @file Shared single-object delivery and resolved deploy-target credential contracts. Types only.
 * Devops owns the runtime kit, provider selection and deploy file representation.
 */

export type SiteUpdateAvailability =
  | { kind: 'unavailable' }
  | { kind: 'current'; runningVersion: string }
  | { kind: 'available'; runningVersion: string; latest: string; notes: string }
  | { kind: 'check-failed' };

/**
 * The most recent update attempt, so the owner sees the settled result after reconnecting. `updating`
 * means the hand-off was accepted and the replacement is not yet verified; it is never a finished update.
 * `summary` is safe, host-written copy.
 */
export type SiteUpdateLastAttempt = {
  status: 'updating' | 'updated' | 'rolled-back' | 'failed';
  toVersion: string;
  summary: string;
};

export type SiteUpdateStatusReply = { availability: SiteUpdateAvailability; lastAttempt?: SiteUpdateLastAttempt };

/** A private locator is kept by the consumer; only verified public URLs reach recipients. */
export interface ArtifactUpload {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}
/**
 * Single-object delivery. Publishing a whole tree must never own these objects.
 *
 * The share-facing view of `@jini-ai/core/object-store`: `upload`/`delete` are an `ObjectStore`'s
 * `put`/`delete`, `url`/`verify` its `publicAccess`. Hosts select the provider that hands one out
 * through the object-store registry by capability, not by a vendor id.
 */
export interface ArtifactStorePort {
  upload(required: ArtifactUpload, optional?: { signal?: AbortSignal }): Promise<{ url: string }>;
  delete(required: { key: string }, optional?: { signal?: AbortSignal }): Promise<void>;
  /** Anonymous read, or confirmed 404/410 when present=false. Errors are not absence. */
  verify(required: { key: string; url: string; present: boolean; bytes?: number }, optional?: { signal?: AbortSignal }): Promise<boolean>;
  /**
   * Plain words for why `verify` refuses this store's downloads and what to use instead, for a store
   * whose provider cannot send the required headers. Shown to the person in place of the generic refusal.
   */
  readonly unverifiedMessage?: string;
}

/**
 * The resolved saved credential a module builds its target from: always a
 * `token`, plus whatever extra fields that host's credential carries (an
 * account id, bucket coordinates, ...).
 */
export type DeployTargetCredential = { readonly token: string } & Readonly<Record<string, string | undefined>>;
