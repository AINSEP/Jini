/** The host resolves and authorizes this scope before calling the store. */
export interface OwnerSettingsScope {
  readonly ownerId: string;
  readonly workspaceId: string;
}

export interface OwnerSettingsKey extends OwnerSettingsScope {
  readonly key: string;
}

export interface OwnerSettingsAccess {
  /** Only a missing row returns undefined. Storage and decoding failures throw. */
  get(key: OwnerSettingsKey): unknown;
  set(entry: OwnerSettingsKey & { readonly value: unknown }): void;
}

export interface OwnerSettingsStore extends OwnerSettingsAccess {
  /** Run synchronous reads and writes atomically. A thrown error rolls back all writes. */
  transaction<T>(run: (settings: OwnerSettingsAccess) => T): T;
}
