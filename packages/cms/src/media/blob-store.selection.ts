/**
 * @file Where media bytes live: an operator env override, else a stored site setting, else local
 * disk — the one seam behind a host's media blob store, so no read/write path changes when the
 * provider does.
 *
 * Fails LOUD, not silently: an unknown env value or an incomplete remote env config throws here,
 * synchronously at boot — an operator who typos the opt-in must see a startup error, not have the
 * install quietly write local files nobody expected (which would look like "media works" until the
 * next deploy wipes the ephemeral disk).
 *
 * The site setting applies live: every media operation reads it (and, for a remote provider, the
 * saved connection) again, so a change needs no restart. Nothing is copied between providers — a
 * file stays where it was written, and a read the selected provider cannot answer is looked for in
 * the others (see {@link readingEarlierStores}). New writes go only to the selected one. A setting choice that cannot be honoured (provider not
 * installed, credential missing) rejects every media call with the reason, for the same reason: it
 * never falls back to local disk.
 *
 * Keys never change: every provider is handed `computeBlobStorageKey`'s `ws/...` key (plus the
 * operator's key prefix for a remote store), so no stored storage key needs migrating.
 */
import { deferObjectStore, type ObjectStore, type ObjectStoreCreateInput, type ObjectStoreProvider } from "@jini-ai/core/object-store";
import type { ProviderRegistry } from "@jini-ai/core/provider-registry";

import { blobStoreFromObjectStore } from "./blob-store.object-store.js";
import type { BlobStorePort } from "./ports.js";

export type MediaStoreCredential = NonNullable<ObjectStoreCreateInput["credential"]>;

/** One env selector a bundled provider declares (structurally an object-store
 *  env declaration): `required` lists the variables in their operator-facing order. */
export interface MediaStoreEnvDeclaration {
  readonly providerId: string;
  readonly selector: string;
  readonly settings: Readonly<Record<string, string>>;
  readonly credentialFields: Readonly<Record<string, string>>;
  readonly secret: string;
  readonly required: readonly string[];
}

/** The env override, resolved synchronously: unset, local, or a complete config for the provider
 *  whose declaration owns the selector. */
export type MediaStoreEnvChoice =
  | { readonly kind: "unset" }
  | { readonly kind: "local" }
  | { readonly kind: "remote"; readonly providerId: string; readonly settings: Readonly<Record<string, string | undefined>>; readonly credential: MediaStoreCredential };

export interface LoadedMediaStoreRegistry<H> {
  readonly registry: ProviderRegistry<ObjectStoreProvider<H>>;
  /** Log-safe, one line per provider that was not loaded and why. */
  readonly refusals: readonly string[];
}

/** Late-bound boot ports: read on media use, after the composition root has built them. */
export interface MediaObjectStorePorts<H> {
  readonly host: H;
  /** Bundled-source providers for the env override (no activation gate). */
  loadBundledRegistry(): Promise<LoadedMediaStoreRegistry<H>>;
  /** This workspace's installed providers for the site setting. */
  loadSiteRegistry(): Promise<LoadedMediaStoreRegistry<H>>;
  readSetting(): Promise<string>;
  /** The site's saved connection shared with backup shares, for a remote provider id. */
  resolveSharedCredential(required: { readonly providerId: string }): Promise<MediaStoreCredential | undefined>;
}

export interface ReadMediaStoreEnvOptions {
  readonly envDeclarations?: readonly MediaStoreEnvDeclaration[];
}

/**
 * Reads and validates the env override named `envName`. Error texts are the ones operators already
 * know: the declaration supplies the selector and the required variables in their original order,
 * so the messages stay byte-identical.
 * @throws {Error} Unknown backend, or a declared selector without every required variable.
 * @complexity O(1).
 */
export function readMediaStoreEnvChoice(required: { readonly env: Readonly<Record<string, string | undefined>>; readonly envName: string }, optional: ReadMediaStoreEnvOptions = {}): MediaStoreEnvChoice {
  const { env, envName } = required;
  const backend = env[envName];
  if (backend === undefined) return { kind: "unset" };
  if (backend === "local") return { kind: "local" };
  const declarations = optional.envDeclarations ?? [];
  const declaration = declarations.find(entry => entry.selector === backend);
  if (!declaration) {
    const expected = ["local", ...declarations.map(entry => entry.selector)].map(selector => `'${selector}'`).join(" or ");
    throw new Error(`Unknown ${envName} '${backend}' — expected ${expected}.`);
  }
  // Each entry pairs the env var name with its value, so a missing one is reported by its real name.
  const requiredVars = declaration.required;
  const missing = requiredVars.filter(name => !env[name]);
  if (missing.length > 0) {
    throw new Error(`${envName}=${backend} requires ${requiredVars.join(", ")} — missing: ${missing.join(", ")}.`);
  }
  const map = (mapping: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(mapping).map(([field, name]) => [field, env[name]]));
  return {
    kind: "remote", providerId: declaration.providerId,
    settings: map(declaration.settings),
    credential: { fields: map(declaration.credentialFields), secret: env[declaration.secret] as string },
  };
}

/**
 * Builds the media blob store. Synchronous so boot can fail loud before any background work starts;
 * the provider itself is resolved on media use through `ports()`: once for an env-remote choice,
 * and per operation for a setting choice (see {@link followSiteSetting}).
 * @returns The store; whether media is known remote at boot (`mediaIsRemoteByEnv`, env override
 *   only); and `isMediaRemote`, the EFFECTIVE answer (env override, else the site setting) read
 *   when asked — backups use it so a setting-selected remote provider never makes them walk the
 *   unused local folder and omit the "media is not in this backup" note.
 * @throws {Error} See {@link readMediaStoreEnvChoice}.
 * @complexity O(1) now; see {@link followSiteSetting} for each media call.
 */
export function selectMediaBlobStore<H>(
  required: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly envName: string;
    /** Named in the "no saved connection" error so an operator knows what to clear. */
    readonly settingName: string;
    readonly local: () => ObjectStore;
    readonly ports: () => MediaObjectStorePorts<H>;
  },
  optional: ReadMediaStoreEnvOptions = {}
): { readonly blobStore: BlobStorePort; readonly mediaIsRemoteByEnv: boolean; readonly isMediaRemote: () => Promise<boolean> } {
  const { local, settingName, ports } = required;
  const choice = readMediaStoreEnvChoice({ env: required.env, envName: required.envName }, optional);
  let blobStore: BlobStorePort;
  if (choice.kind === "unset") blobStore = blobStorePerOperation({ current: followSiteSetting({ ports, local, settingName }) });
  else {
    const store = choice.kind === "local" ? local() : deferObjectStore({ load: () => loadEnvObjectStore({ choice, ports: ports() }) });
    blobStore = blobStoreFromObjectStore({ store });
  }
  const isMediaRemote = async () => (choice.kind === "unset" ? (await settingProviderId({ ports: ports() })) !== "local" : choice.kind === "remote");
  return { blobStore, mediaIsRemoteByEnv: choice.kind === "remote", isMediaRemote };
}

/**
 * A `BlobStorePort` that picks its object store once per port operation. Choosing here rather than
 * per object-store call keeps a multi-step operation (`putIfAbsent`: write, size check, repair) on
 * one provider even if the setting changes while it runs. A staged writer stays bound to the store
 * it was resolved from.
 * @complexity One `current()` per operation, plus that operation's own store calls.
 */
function blobStorePerOperation(required: { readonly current: () => Promise<ObjectStore> }): BlobStorePort {
  const view = async () => blobStoreFromObjectStore({ store: await required.current() });
  return {
    resolveStagedWriter: async (input, options) => (await view()).resolveStagedWriter!(input, options),
    put: async input => (await view()).put(input),
    putIfAbsent: async input => (await view()).putIfAbsent(input),
    get: async input => (await view()).get(input),
    // Optional on the port only for custom adapters; blobStoreFromObjectStore always defines it.
    sizeOf: async input => (await view()).sizeOf!(input),
    exists: async input => (await view()).exists(input),
    remove: async input => (await view()).remove(input),
  };
}

/**
 * The store the site setting names now, which also reads files an earlier choice left behind. One
 * store is kept per provider and rebuilt when its saved connection differs from the one it was built
 * with. The connection is read, and the private-bucket rule applied, on every call, so a connection
 * that stops passing is never served from the cache. A failed load is retried by the next call
 * ({@link deferObjectStore}). The cache key holds the secret in memory only; it is never logged or
 * put in an error.
 *
 * Earlier stores are local disk and every other registered provider with a saved connection that
 * passes the private-bucket rule, so they are found again after a restart. A provider whose saved
 * connection was removed, or a bucket the same provider no longer names, is not read.
 * @throws {Error} For the selected provider: missing connection, refused bucket, or an unavailable or
 *   refusing provider.
 * @complexity Per call: one setting read and, for a remote provider, one credential read; a registry
 *   load only when a store has to be built. A miss adds one registry load and one credential read per
 *   other registered provider.
 */
function followSiteSetting<H>(required: { readonly ports: () => MediaObjectStorePorts<H>; readonly local: () => ObjectStore; readonly settingName: string }): () => Promise<ObjectStore> {
  const localStore = deferObjectStore({ load: async () => required.local() });
  const remoteStores = new Map<string, { readonly connection: string; readonly store: ObjectStore }>();
  const remoteStore = ({ providerId, credential, bucket }: { providerId: string; credential: MediaStoreCredential; bucket: string }): ObjectStore => {
    const connection = connectionKey({ credential });
    // No await between this lookup and the insert, so concurrent first calls share one store.
    const cached = remoteStores.get(providerId);
    if (cached?.connection === connection) return cached.store;
    const ports = required.ports();
    const settings = { bucket, keyPrefix: credential.fields.mediaKeyPrefix };
    const store = deferObjectStore({ load: async () => createFrom({ loaded: await ports.loadSiteRegistry(), providerId, settings, credential, host: ports.host }) });
    remoteStores.set(providerId, { connection, store });
    return store;
  };
  const selectedStore = async (providerId: string): Promise<ObjectStore> => {
    if (providerId === "local") return localStore;
    const credential = await required.ports().resolveSharedCredential({ providerId });
    if (!credential) throw new Error(`Media storage '${providerId}' has no saved connection — connect it first, or clear ${required.settingName}.`);
    return remoteStore({ providerId, credential, bucket: privateMediaBucket({ providerId, credential }) });
  };
  async function* earlierStores(selected: string): AsyncGenerator<() => Promise<ObjectStore | undefined>> {
    if (selected !== "local") yield async () => localStore;
    const ports = required.ports();
    for (const { id } of (await ports.loadSiteRegistry()).registry.list()) {
      if (id === selected) continue;
      yield async () => {
        const credential = await ports.resolveSharedCredential({ providerId: id });
        const bucket = credential && mediaBucketOf({ credential });
        return credential && bucket ? remoteStore({ providerId: id, credential, bucket }) : undefined;
      };
    }
  }
  return async () => {
    const providerId = await settingProviderId({ ports: required.ports() });
    return readingEarlierStores({ current: await selectedStore(providerId), earlier: () => earlierStores(providerId) });
  };
}

/** What a look through the earlier stores found; `failure` is the first one that could not be asked. */
interface EarlierLookup<T> { readonly found?: { readonly store: ObjectStore; readonly value: T }; readonly failure?: unknown }

/** One earlier provider's answer. Its failure is returned, so the remaining providers are still asked. @complexity One open and at most one read. */
async function tryEarlier<T>(
  required: { readonly open: () => Promise<ObjectStore | undefined>; readonly read: (store: ObjectStore) => Promise<T | null> },
  _optional: Record<string, never> = {},
): Promise<EarlierLookup<T>> {
  try {
    const store = await required.open();
    if (!store) return {};
    const value = await required.read(store);
    return value === null ? {} : { found: { store, value } };
  } catch (error) {
    return { failure: error };
  }
}

/** Asks each earlier store in turn. One that cannot be asked does not hide the ones after it. @complexity O(providers). */
async function findEarlier<T>(
  required: { readonly earlier: () => AsyncIterable<() => Promise<ObjectStore | undefined>>; readonly read: (store: ObjectStore) => Promise<T | null> },
  _optional: Record<string, never> = {},
): Promise<EarlierLookup<T>> {
  let failure: unknown;
  try {
    for await (const open of required.earlier()) {
      const attempt = await tryEarlier({ open, read: required.read });
      if (attempt.found) return { found: attempt.found };
      failure ??= attempt.failure;
    }
  } catch (error) {
    failure ??= error;
  }
  return { failure };
}

/**
 * `current`, plus read access to files that stayed with an earlier provider. Writes go to `current`
 * only. A delete removes the selected provider's copy; only when it holds none is the file removed
 * from the earlier provider it is read from.
 * @throws {Error} A `get` that found nothing while an earlier provider could not be checked.
 * @complexity One `current` call; a miss asks each earlier store once.
 */
function readingEarlierStores(required: { readonly current: ObjectStore; readonly earlier: () => AsyncIterable<() => Promise<ObjectStore | undefined>> }, _optional: Record<string, never> = {}): ObjectStore {
  const { current, earlier } = required;
  return {
    resolveStagedWriter: async (input, options) => current.resolveStagedWriter?.(input, options),
    put: (input, options) => current.put(input, options),
    async get(input) {
      const bytes = await current.get(input);
      if (bytes !== null) return bytes;
      const { found, failure } = await findEarlier({ earlier, read: store => store.get(input) });
      if (found) return found.value;
      if (failure !== undefined) throw new Error(`blob '${input.key}' was not found, and an earlier storage provider could not be checked`, { cause: failure });
      return null;
    },
    async head(input) {
      return (await current.head(input)) ?? (await findEarlier({ earlier, read: store => store.head(input) })).found?.value ?? null;
    },
    async delete(input): Promise<void> {
      if (await current.head(input) !== null) {
        await current.delete(input);
        return;
      }
      const { found } = await findEarlier({ earlier, read: store => store.head(input) });
      await (found?.store ?? current).delete(input);
    },
  };
}

/** Equal for equal connections whatever order the host lists the fields in. Contains the secret. @complexity O(f log f) in the field count. */
function connectionKey(required: { readonly credential: MediaStoreCredential }): string {
  const { fields, secret } = required.credential;
  return JSON.stringify([Object.keys(fields).sort().map(name => [name, fields[name]]), secret]);
}

/** The site setting's provider id, blank meaning the registry default `local`. @complexity One setting read. */
async function settingProviderId<H>(required: { readonly ports: MediaObjectStorePorts<H> }): Promise<string> {
  return (await required.ports.readSetting()) || "local";
}

/**
 * Builds the env override's provider from the bundled registry.
 * @throws {Error} The chosen provider is not available or refused its configuration.
 * @complexity One registry load.
 */
async function loadEnvObjectStore<H>(required: { readonly choice: Extract<MediaStoreEnvChoice, { kind: "remote" }>; readonly ports: MediaObjectStorePorts<H> }): Promise<ObjectStore> {
  const { choice, ports } = required;
  return createFrom({ loaded: await ports.loadBundledRegistry(), providerId: choice.providerId, settings: choice.settings, credential: choice.credential, host: ports.host });
}

/**
 * The shared connection's bucket is the PUBLIC publish/share bucket; media (drafts included) must
 * live in a private bucket of its own, so only an explicit `mediaBucket` is ever used — and one that
 * names the public bucket again (compared trimmed and case-folded, as bucket names are lowercase) is
 * refused, or private originals would be written into public storage.
 * @returns The trimmed `mediaBucket`.
 * @throws {Error} `mediaBucket` is blank, or is the public `bucket`.
 * @complexity O(name length).
 */
function privateMediaBucket(required: { readonly providerId: string; readonly credential: MediaStoreCredential }): string {
  const { providerId, credential } = required;
  const bucket = mediaBucketOf({ credential });
  if (bucket) return bucket;
  if (!credential.fields.mediaBucket?.trim()) throw new Error(`Media storage '${providerId}' needs the connection's 'mediaBucket' field (a private bucket) — the publish bucket is public and is never used for media.`);
  throw new Error(`Media storage '${providerId}' needs a 'mediaBucket' different from the connection's public 'bucket' — media (drafts included) must live in a private bucket.`);
}

/** The connection's usable private media bucket (trimmed), or `undefined`; see {@link privateMediaBucket}. @complexity O(name length). */
function mediaBucketOf(required: { readonly credential: MediaStoreCredential }, _optional: Record<string, never> = {}): string | undefined {
  const bucket = required.credential.fields.mediaBucket?.trim();
  return bucket && bucket.toLowerCase() !== required.credential.fields.bucket?.trim().toLowerCase() ? bucket : undefined;
}

/**
 * Both callers always hold a credential (a remote env choice validates it at boot; the setting path refuses
 * without a saved connection), so it is required here rather than optional.
 * @throws {Error} Unknown provider (with the registry's refusals) or a refused configuration. @complexity O(1).
 */
function createFrom<H>(required: { readonly loaded: LoadedMediaStoreRegistry<H>; readonly providerId: string; readonly credential: MediaStoreCredential } & ObjectStoreCreateInput<H>): ObjectStore {
  const { loaded, providerId, settings, credential, host } = required;
  const entry = loaded.registry.get({ id: providerId });
  if (!entry) {
    const why = loaded.refusals.length > 0 ? ` (${loaded.refusals.join("; ")})` : "";
    throw new Error(`Media storage provider '${providerId}' is not available${why}.`);
  }
  const created = entry.provider.create({ settings, credential, host });
  if (created.status !== "ok") throw new Error(`Media storage provider '${providerId}' refused its configuration: ${created.error.message}`);
  return created.value;
}
