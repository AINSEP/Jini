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
 * file stays where it was written and is found again only when that provider is selected. A setting choice that cannot be honoured (provider not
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
 * The store the site setting names now. One store is kept per provider and rebuilt when its saved
 * connection differs from the one it was built with. The connection is read, and the private-bucket
 * rule applied, on every call, so a connection that stops passing is never served from the cache.
 * A failed load is retried by the next call ({@link deferObjectStore}). The cache key holds the
 * secret in memory only; it is never logged or put in an error.
 * @throws {Error} Missing connection, refused bucket, or an unavailable or refusing provider.
 * @complexity Per call: one setting read and, for a remote provider, one credential read; a registry
 *   load only when a store has to be built.
 */
function followSiteSetting<H>(required: { readonly ports: () => MediaObjectStorePorts<H>; readonly local: () => ObjectStore; readonly settingName: string }): () => Promise<ObjectStore> {
  const localStore = deferObjectStore({ load: async () => required.local() });
  const remoteStores = new Map<string, { readonly connection: string; readonly store: ObjectStore }>();
  return async () => {
    const ports = required.ports();
    const providerId = await settingProviderId({ ports });
    if (providerId === "local") return localStore;
    const credential = await ports.resolveSharedCredential({ providerId });
    if (!credential) throw new Error(`Media storage '${providerId}' has no saved connection — connect it first, or clear ${required.settingName}.`);
    const bucket = privateMediaBucket({ providerId, credential });
    const connection = connectionKey({ credential });
    // No await between this lookup and the insert, so concurrent first calls share one store.
    const cached = remoteStores.get(providerId);
    if (cached?.connection === connection) return cached.store;
    const settings = { bucket, keyPrefix: credential.fields.mediaKeyPrefix };
    const store = deferObjectStore({ load: async () => createFrom({ loaded: await ports.loadSiteRegistry(), providerId, settings, credential, host: ports.host }) });
    remoteStores.set(providerId, { connection, store });
    return store;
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
  const bucket = credential.fields.mediaBucket?.trim();
  if (!bucket) throw new Error(`Media storage '${providerId}' needs the connection's 'mediaBucket' field (a private bucket) — the publish bucket is public and is never used for media.`);
  if (bucket.toLowerCase() === credential.fields.bucket?.trim().toLowerCase()) {
    throw new Error(`Media storage '${providerId}' needs a 'mediaBucket' different from the connection's public 'bucket' — media (drafts included) must live in a private bucket.`);
  }
  return bucket;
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
