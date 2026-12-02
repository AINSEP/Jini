type Pad = Record<string, never>;
type Awaitable<T> = T | Promise<T>;

/** Opaque host IDs, never paths. A revision pins a citation to the version the user selected. */
export interface ConversationReference {
  readonly kind: 'library-file' | 'source-note' | 'generated-draft';
  readonly id: string;
  readonly revision: string;
}

/** Obtain both fields from authenticated host state, never tool arguments. */
export interface ReferenceScope {
  readonly principalId: string;
  readonly conversationId: string;
}

export interface SelectedReference {
  readonly reference: ConversationReference;
  readonly title: string;
}

export interface ReferenceGrant extends SelectedReference {
  readonly id: string;
  readonly scope: ReferenceScope;
  readonly issuedAt: number;
}

/** Safe to persist on a review card. Possession alone conveys no authority. */
export interface ReferenceCitation {
  readonly grantId: string;
  readonly reference: ConversationReference;
}

/** The host reads bytes/notes and supplies bounded display text and an authenticated open link. */
export interface ResolvedReference extends SelectedReference {
  readonly text: string;
  readonly href?: string;
  readonly mediaType?: string;
}

export type ReferenceResolution =
  | { readonly status: 'unavailable'; readonly citation: ReferenceCitation }
  | { readonly status: 'resolved'; readonly citation: ReferenceCitation; readonly source: ResolvedReference };

/**
 * Durable adapters must atomically insert unique IDs and retain revoked ID tombstones. Records
 * are immutable: a revoked ID cannot be reissued, and a different revision needs a new grant.
 * Scope is part of every read/revoke predicate; no ownerless or conversationless wildcard.
 */
export interface ReferenceGrantStore {
  insert(required: { grant: ReferenceGrant }, optional?: Pad): Awaitable<void>;
  get(required: { scope: ReferenceScope; grantId: string }, optional?: Pad): Awaitable<ReferenceGrant | null>;
  list(required: { scope: ReferenceScope }, optional?: Pad): Awaitable<readonly ReferenceGrant[]>;
  revoke(required: { scope: ReferenceScope; grantId: string }, optional?: Pad): Awaitable<boolean>;
}

export interface ConversationReferencePorts {
  readonly store: ReferenceGrantStore;
  /** Must verify a real user selection receipt, its owner, target chat and current source access.
   * Return null on refusal. This is a host API, never registered as an agent tool. */
  verifySelection(required: { scope: ReferenceScope; selectionId: string }, optional?: Pad): Awaitable<SelectedReference | null>;
  /** Recheck source access and revision on every read; return null for removed/inaccessible sources.
   * Do not deliver bytes or CLI directory access here: those cannot be recalled on revocation. */
  read(required: { scope: ReferenceScope; reference: ConversationReference }, optional?: Pad): Awaitable<ResolvedReference | null>;
  /** Unpredictable, globally unique opaque IDs; supplied by the host's crypto source. */
  mintId(required: Pad, optional?: Pad): string;
  now(required: Pad, optional?: Pad): number;
}

export interface ConversationReferences {
  issue(required: { scope: ReferenceScope; selectionId: string }, optional?: Pad): Promise<ReferenceGrant>;
  list(required: { scope: ReferenceScope }, optional?: Pad): Promise<readonly ReferenceGrant[]>;
  resolve(required: { scope: ReferenceScope; citation: ReferenceCitation }, optional?: Pad): Promise<ReferenceResolution>;
  revoke(required: { scope: ReferenceScope; grantId: string }, optional?: Pad): Promise<boolean>;
}
