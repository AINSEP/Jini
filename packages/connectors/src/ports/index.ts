/**
 * @file The connector ports: the interfaces a host binds and the data they carry.
 *
 * Types only. Every runtime piece of this package depends on these declarations,
 * never on a concrete transport, store or UI kit; the host supplies the real
 * implementations (the `./mcp` adapter is one for `ConnectorInstaller`, the
 * React subpath renders `ConnectorsCopy`).
 */

/** One discoverable connector, normalized from a registry entry, a host-curated entry or a pasted URL. */
export interface ConnectorListing {
  /** Stable catalog identity: the registry name, or the URL-derived name for `source: 'url'`. */
  readonly id: string;
  /** Registry name (`namespace/server`) or URL-derived name. */
  readonly name: string;
  /** Namespace before the first `/` (the URL host for a URL listing). */
  readonly publisher: string;
  /** Display copy only. Verification always uses the namespace. */
  readonly publisherName?: string | undefined;
  /** Optional HTTPS artwork for the card. */
  readonly iconUrl?: string | undefined;
  /** Short human title, e.g. `docs` for `acme/docs`. */
  readonly title: string;
  readonly description: string;
  readonly version: string;
  readonly transport: 'remote' | 'local';
  /** The remote endpoint, present for a remote listing that names one. */
  readonly remoteUrl?: string;
  /**
   * How the connector authenticates: a browser OAuth flow, operator-supplied headers, nothing,
   * or not stated, in which case the installer asks the server before saving.
   */
  readonly auth: 'oauth' | 'headers' | 'none' | 'unknown';
  /** Header names the remote requires, in declaration order, without their values. */
  readonly requiredHeaders: readonly string[];
  /** Whether the host has verified this publisher. */
  readonly verifiedPublisher: boolean;
  readonly source: 'registry' | 'curated' | 'url' | 'folder';
}

/** One connector already stored for the current workspace. */
export interface InstalledConnector {
  /** The stored connection id. */
  readonly id: string;
  /** Catalog identity when the installer uses its own opaque connection IDs. */
  readonly listingId?: string;
  readonly title: string;
  readonly transport: 'remote' | 'local';
  readonly url: string | null;
  readonly auth: 'oauth' | 'headers' | 'none';
  /** `checking` is a passing state while a connection is being tested; a store never saves it. */
  readonly status: 'connected' | 'needs_auth' | 'disabled' | 'offline' | 'error' | 'checking';
  /** Why an `offline` or `error` connection is not usable, in words safe to show and to give the assistant. */
  readonly reason?: string;
  /** The code a person can report alongside `reason`. */
  readonly code?: string;
}

/** What a connect attempt produced. A refusal throws a `ConnectorError` instead. */
export type ConnectResult =
  | { readonly status: 'connected' | 'disabled'; readonly serverId: string }
  | { readonly status: 'needs_auth'; readonly serverId: string; readonly authUrl?: string };

/** Which app or area a call is for, so one connector can be on for one and off for another. */
export interface ConnectorScope {
  readonly scopeId?: string;
}

/**
 * The host-bound installation port: connect a listing or URL, list what is stored, disconnect one.
 * The trailing scope is passed only when the host gives one; an installer may ignore it.
 * Connecting a listing whose address is already stored resumes that connection, not a second one.
 */
export interface ConnectorInstaller {
  connect(request: { readonly listing: ConnectorListing } | { readonly url: string }, scope?: ConnectorScope): Promise<ConnectResult>;
  list(scope?: ConnectorScope): Promise<InstalledConnector[]>;
  disconnect(id: string, scope?: ConnectorScope): Promise<void>;
  /** Turns a stored connection on or off. The on/off switch is shown only when this exists. */
  setEnabled?(id: string, enabled: boolean, scope?: ConnectorScope): Promise<void>;
  /** Tests one stored connection again; `list` then reports the outcome. Without it, Retry only re-reads the list. */
  check?(id: string, scope?: ConnectorScope): Promise<void>;
}

/** The subset of a `fetch` response the registry client reads. */
export interface RegistryFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: ReadableStream<Uint8Array> | null;
}

/** A fetch-like port, so the catalog runs on the host's transport (and in tests without one). */
export type RegistryFetch = (input: { readonly url: string; readonly signal?: AbortSignal }) => Promise<RegistryFetchResponse>;

/** A TTL cache for registry pages. `set` receives the absolute expiry so the cache stays clock-free. */
export interface ListingCache {
  get(input: { readonly key: string; readonly nowMs: number }): string | undefined | Promise<string | undefined>;
  set(input: { readonly key: string; readonly value: string; readonly expiresAtMs: number }): void | Promise<void>;
}

/** The time source; structurally the same as `@jini-ai/core/primitives`' `Clock`. */
export interface Clock {
  nowMs(): number;
}

/** Host-supplied UI strings. The React subpath renders no copy of its own. */
export interface ConnectorsCopy {
  readonly pageTitle: string;
  /** Where the settings screen lives, and what its link is called. */
  readonly settingsLink: string;
  readonly settingsLabel: string;
  readonly searchPlaceholder: string;
  readonly showCommunityLabel: string;
  readonly pasteUrlLabel: string;
  readonly urlPlaceholder: string;
  readonly connectAction: string;
  readonly connectingAction: string;
  readonly connectedStatus: string;
  readonly needsAuthStatus: string;
  readonly disconnectAction: string;
  readonly verifiedBadge: string;
  readonly communityBadge: string;
  readonly emptyState: string;
  readonly loadingState: string;
  readonly errorState: string;
  readonly invalidUrl: string;
  readonly retryAction?: string;
  readonly checkSignInAction?: string;
  // The remaining keys have English defaults in the React subpath.
  readonly connectorsTabLabel?: string;
  /** Accessible name of the tab list. */
  readonly viewsLabel?: string;
  readonly addConnectorAction?: string;
  readonly manageConnectorsAction?: string;
  readonly noneAddedState?: string;
  /** Label of the on/off switch on an added connector. */
  readonly enabledLabel?: string;
  readonly disabledStatus?: string;
  readonly closeAction?: string;
  readonly configInputLabel?: string;
  readonly previewAction?: string;
  readonly localCommandLabel?: string;
  readonly savingAction?: string;
  readonly saveToFolderAction?: string;
  readonly cancelAction?: string;
  readonly loadMoreAction?: string;
  readonly curatedSourceLabel?: string;
  readonly folderSourceLabel?: string;
  readonly registrySourceLabel?: string;
  readonly urlSourceLabel?: string;
  /** Said after a sign-in finished elsewhere, followed by the connector's title. */
  readonly signedInStatus?: string;
  readonly offlineStatus?: string;
  readonly errorStatus?: string;
  readonly checkingStatus?: string;
}

/** One catalog read: free-text query, whether community publishers are allowed, and whether local entries are. */
export interface ConnectorCatalogQuery {
  readonly query?: string;
  readonly includeCommunity?: boolean;
  readonly allowLocal?: boolean;
}

/** A catalog page plus what the registry client had to drop or serve stale. */
export interface ConnectorCatalogResult {
  readonly listings: readonly ConnectorListing[];
  readonly nextCursor: string | null;
  /** Entries the registry returned that failed validation. */
  readonly dropped: number;
  /** True when the registry was unreachable and a cached page was served instead. */
  readonly stale: boolean;
}

/** The catalog capability the agent tools and the React hooks consume; the host binds it. */
export interface ConnectorCatalogPort {
  list(input?: ConnectorCatalogQuery): Promise<ConnectorCatalogResult>;
  find(input: { readonly id: string }): Promise<ConnectorListing | undefined>;
}

export type ConnectorFolderRow =
  | { readonly file: string; readonly listing: ConnectorListing }
  | { readonly file: string; readonly code: string; readonly message: string };

/** A live folder snapshot the host can pass through to browser consumers. */
export interface ConnectorFolderPort {
  list(): readonly ConnectorFolderRow[];
  subscribe(notify: () => void): () => void;
}
