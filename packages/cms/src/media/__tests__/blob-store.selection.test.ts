import { describe, expect, it, vi } from "vitest";
import { createObjectStoreRegistry, type ObjectStore, type ObjectStoreProvider } from "@jini-ai/core/object-store";
import { providerOk, providerRejected } from "@jini-ai/core/provider-registry";
import { readMediaStoreEnvChoice, selectMediaBlobStore, type MediaObjectStorePorts } from "../blob-store.selection.js";

const declaration = { providerId: "example_store", selector: "example", settings: { bucket: "EX_BUCKET" }, credentialFields: { accessKeyId: "EX_KEY" }, secret: "EX_SECRET", required: ["EX_BUCKET", "EX_KEY", "EX_SECRET"] };
const localStore = {} as ObjectStore;
const ports = (setting: string, credential?: { fields: Record<string, string | undefined>; secret: string }): (() => MediaObjectStorePorts<null>) => () => ({
  host: null,
  loadBundledRegistry: async () => { throw new Error("not used"); },
  loadSiteRegistry: async () => { throw new Error("not used"); },
  readSetting: async () => setting,
  resolveSharedCredential: async () => credential,
});

describe("readMediaStoreEnvChoice", () => {
  it("reads the env name it is given", () => {
    expect(readMediaStoreEnvChoice({ env: {}, envName: "MEDIA_STORE" })).toEqual({ kind: "unset" });
    expect(readMediaStoreEnvChoice({ env: { MEDIA_STORE: "local" }, envName: "MEDIA_STORE" })).toEqual({ kind: "local" });
  });
  it("names that env in its errors and maps a complete remote config", () => {
    expect(() => readMediaStoreEnvChoice({ env: { MEDIA_STORE: "nope" }, envName: "MEDIA_STORE" }, { envDeclarations: [declaration] })).toThrow("Unknown MEDIA_STORE 'nope' — expected 'local' or 'example'.");
    expect(() => readMediaStoreEnvChoice({ env: { MEDIA_STORE: "example", EX_BUCKET: "b" }, envName: "MEDIA_STORE" }, { envDeclarations: [declaration] })).toThrow("MEDIA_STORE=example requires EX_BUCKET, EX_KEY, EX_SECRET — missing: EX_KEY, EX_SECRET.");
    expect(readMediaStoreEnvChoice({ env: { MEDIA_STORE: "example", EX_BUCKET: "b", EX_KEY: "k", EX_SECRET: "s" }, envName: "MEDIA_STORE" }, { envDeclarations: [declaration] }))
      .toEqual({ kind: "remote", providerId: "example_store", settings: { bucket: "b" }, credential: { fields: { accessKeyId: "k" }, secret: "s" } });
  });
});

describe("selectMediaBlobStore", () => {
  it("uses the injected local store for an explicit local override, never touching the ports", () => {
    let localCalls = 0;
    const result = selectMediaBlobStore({ env: { MEDIA_STORE: "local" }, envName: "MEDIA_STORE", settingName: "media.store", local: () => { localCalls += 1; return localStore; }, ports: () => { throw new Error("ports must not be read"); } });
    expect(localCalls).toBe(1);
    expect(result.mediaIsRemoteByEnv).toBe(false);
  });
  it("names the setting when a remote setting has no saved connection", async () => {
    const { isMediaRemote, blobStore } = selectMediaBlobStore({ env: {}, envName: "MEDIA_STORE", settingName: "media.store", local: () => localStore, ports: ports("example_store") });
    expect(await isMediaRemote()).toBe(true);
    await expect(blobStore.get({ storageKey: "ws/a/blobs/aa/aa" } as never)).rejects.toThrow("Media storage 'example_store' has no saved connection — connect it first, or clear media.store.");
  });
  it("refuses a mediaBucket that names the public bucket", async () => {
    const { blobStore } = selectMediaBlobStore({ env: {}, envName: "MEDIA_STORE", settingName: "media.store", local: () => localStore, ports: ports("example_store", { fields: { bucket: "pub", mediaBucket: " PUB " }, secret: "s" }) });
    await expect(blobStore.get({ storageKey: "ws/a/blobs/aa/aa" } as never)).rejects.toThrow("needs a 'mediaBucket' different from the connection's public 'bucket'");
  });
});

function memoryObjectStore(): ObjectStore {
  const objects = new Map<string, Uint8Array>();
  return {
    async get({ key }) { return objects.get(key) ?? null; },
    async put({ key, bytes }, { ifAbsent } = {}) {
      if (ifAbsent && objects.has(key)) return { written: false };
      objects.set(key, bytes);
      return { written: true };
    },
    async head({ key }) { const value = objects.get(key); return value ? { size: value.byteLength } : null; },
    async delete({ key }) { objects.delete(key); },
  };
}

const required = { envName: "MEDIA_STORE", settingName: "media.store", local: () => { throw new Error("unexpected local storage"); } };
const remoteEnv = { MEDIA_STORE: "example", EX_BUCKET: "private-override", EX_KEY: "key", EX_SECRET: "fixture-secret" };
const digest = "aa" + "b".repeat(62);
const storageKey = `ws/west/blobs/aa/${digest}`;
const payload = Uint8Array.from([7, 8, 9]);

it("environment remote selection binds the bundled provider and never reads the site setting or saved credential", async () => {
  const create = vi.fn<ObjectStoreProvider<string>["create"]>(() => providerOk({ value: memoryObjectStore() }));
  const registry = createObjectStoreRegistry<string>({}, { seed: [{ id: "example_store", provider: { create } }] });
  const notUsed = async (): Promise<never> => { throw new Error("site binding must not run"); };
  const loadBundledRegistry = vi.fn(async () => ({ registry, refusals: [] }));
  const { blobStore, mediaIsRemoteByEnv, isMediaRemote } = selectMediaBlobStore({
    ...required, env: remoteEnv, ports: () => ({
      host: "kit", loadBundledRegistry, loadSiteRegistry: notUsed, readSetting: notUsed, resolveSharedCredential: notUsed,
    }),
  }, { envDeclarations: [declaration] });
  expect(mediaIsRemoteByEnv).toBe(true);
  expect(await isMediaRemote()).toBe(true);
  expect(create.mock.calls).toEqual([]);
  expect(await blobStore.put({ workspaceId: "west", sha256: digest, bytes: payload })).toEqual({ storageKey });
  expect(await blobStore.get({ storageKey })).toEqual(payload);
  expect(create.mock.calls).toEqual([[{ settings: { bucket: "private-override" }, credential: { fields: { accessKeyId: "key" }, secret: "fixture-secret" }, host: "kit" }]]);
  expect(loadBundledRegistry.mock.calls).toEqual([[]]);
});

it("site selection insists on a private bucket and binds its trimmed name and media prefix", async () => {
  let fields = { bucket: "website-public", mediaBucket: "  ", mediaKeyPrefix: "gallery/" };
  const create = vi.fn<ObjectStoreProvider<null>["create"]>(() => providerOk({ value: memoryObjectStore() }));
  const registry = createObjectStoreRegistry<null>({}, { seed: [{ id: "example_store", provider: { create } }] });
  const creds = vi.fn<MediaObjectStorePorts<null>["resolveSharedCredential"]>(async () => ({ fields, secret: "fixture-secret" }));
  const { blobStore, isMediaRemote } = selectMediaBlobStore({
    ...required, env: {}, ports: () => ({
      host: null, loadBundledRegistry: async () => { throw new Error("wrong registry"); },
      loadSiteRegistry: async () => ({ registry, refusals: [] }), readSetting: async () => "example_store", resolveSharedCredential: creds,
    }),
  });
  expect(await isMediaRemote()).toBe(true);
  await expect(blobStore.get({ storageKey })).rejects.toThrow("needs the connection's 'mediaBucket' field (a private bucket)");
  expect(create.mock.calls).toEqual([]);
  fields = { ...fields, mediaBucket: "  asset-vault  " };
  await blobStore.put({ workspaceId: "west", sha256: digest, bytes: payload });
  expect(await blobStore.get({ storageKey })).toEqual(payload);
  // The saved connection is read again by every operation, so a changed one applies at once.
  expect(creds.mock.calls).toEqual([[{ providerId: "example_store" }], [{ providerId: "example_store" }], [{ providerId: "example_store" }]]);
  expect(create.mock.calls).toEqual([[{ settings: { bucket: "asset-vault", keyPrefix: "gallery/" }, credential: { fields, secret: "fixture-secret" }, host: null }]]);
});

it("unavailable and refusing providers never fall back to local storage", async () => {
  const registry = createObjectStoreRegistry<null>();
  let refusals: string[] = [];
  const { blobStore } = selectMediaBlobStore({ ...required, env: remoteEnv, ports: () => ({
    ...ports("should not be used")(), loadBundledRegistry: async () => ({ registry, refusals }),
  }) }, { envDeclarations: [declaration] });
  await expect(blobStore.get({ storageKey })).rejects.toThrow("Media storage provider 'example_store' is not available.");
  refusals = ["manifest refused", "connection disabled"];
  await expect(blobStore.get({ storageKey })).rejects.toThrow("Media storage provider 'example_store' is not available (manifest refused; connection disabled).");
  registry.register({ definition: { id: "example_store", provider: { create: () => providerRejected({ code: "invalid_request", message: "private bucket not reachable" }) } } });
  await expect(blobStore.get({ storageKey })).rejects.toThrow("Media storage provider 'example_store' refused its configuration: private bucket not reachable");
});

it("an unknown backend with no declarations lists only 'local' as the accepted value", () => {
  expect(() => readMediaStoreEnvChoice({ env: { MEDIA_STORE: "example" }, envName: "MEDIA_STORE" })).toThrow("Unknown MEDIA_STORE 'example' — expected 'local'.");
});

it("an unset env with a blank site setting stays on the injected local store and reports media as not remote", async () => {
  const local = memoryObjectStore();
  let localCalls = 0;
  const credentialReads: unknown[] = [];
  const { blobStore, mediaIsRemoteByEnv, isMediaRemote } = selectMediaBlobStore({
    ...required, env: {}, local: () => { localCalls += 1; return local; }, ports: () => ({
      ...ports("")(), resolveSharedCredential: async (input) => { credentialReads.push(input); return undefined; },
    }),
  });
  expect(mediaIsRemoteByEnv).toBe(false);
  expect(await isMediaRemote()).toBe(false);
  expect(localCalls).toBe(0);
  expect(await blobStore.put({ workspaceId: "west", sha256: digest, bytes: payload })).toEqual({ storageKey });
  expect(await local.get({ key: storageKey })).toEqual(payload);
  expect(localCalls).toBe(1);
  expect(credentialReads).toEqual([]);
});

it("a site connection with a private media bucket and no public bucket binds the media bucket", async () => {
  const create = vi.fn<ObjectStoreProvider<null>["create"]>(() => providerOk({ value: memoryObjectStore() }));
  const registry = createObjectStoreRegistry<null>({}, { seed: [{ id: "example_store", provider: { create } }] });
  const fields = { mediaBucket: "media-only" };
  const { blobStore } = selectMediaBlobStore({
    ...required, env: {}, ports: () => ({
      ...ports("example_store", { fields, secret: "fixture-secret" })(), loadSiteRegistry: async () => ({ registry, refusals: [] }),
    }),
  });
  await expect(blobStore.get({ storageKey })).rejects.toThrow(`blob '${storageKey}' was not found`);
  expect(create.mock.calls).toEqual([[{ settings: { bucket: "media-only", keyPrefix: undefined }, credential: { fields, secret: "fixture-secret" }, host: null }]]);
});

/** A live site: the setting and saved connections are mutable, and every provider keeps its own objects. */
function liveSite() {
  const site = {
    setting: "",
    connections: new Map<string, { fields: Record<string, string | undefined>; secret: string }>([
      ["example_store", { fields: { bucket: "pub", mediaBucket: "vault-a" }, secret: "fixture-secret" }],
    ]),
  };
  const buckets = new Map<string, ObjectStore>();
  const bucket = (name: string) => {
    let store = buckets.get(name);
    if (!store) { store = memoryObjectStore(); buckets.set(name, store); }
    return store;
  };
  const local = memoryObjectStore();
  const create = vi.fn<ObjectStoreProvider<null>["create"]>(({ settings }) => providerOk({ value: bucket(settings.bucket as string) }));
  const registry = createObjectStoreRegistry<null>({}, { seed: [{ id: "example_store", provider: { create } }, { id: "other_store", provider: { create } }] });
  const loadSiteRegistry = vi.fn(async () => ({ registry, refusals: [] as string[] }));
  const localFactory = vi.fn(() => local);
  const selected = selectMediaBlobStore({
    ...required, env: {}, local: localFactory, ports: () => ({
      host: null, loadBundledRegistry: async () => { throw new Error("wrong registry"); }, loadSiteRegistry,
      readSetting: async () => site.setting, resolveSharedCredential: async ({ providerId }) => site.connections.get(providerId),
    }),
  });
  return { ...selected, site, bucket, local, localFactory, create, loadSiteRegistry };
}

const put = { workspaceId: "west", sha256: digest, bytes: payload };

it("a setting change applies to the next operation, local to remote and back, without moving files", async () => {
  const { blobStore, isMediaRemote, site, bucket, local, localFactory, create } = liveSite();
  await blobStore.put(put);
  expect(await local.get({ key: storageKey })).toEqual(payload);

  site.setting = "example_store";
  expect(await isMediaRemote()).toBe(true);
  // The file stored before the change is still read from where it is, and is not copied.
  expect(await blobStore.exists({ storageKey })).toBe(true);
  expect(await blobStore.get({ storageKey })).toEqual(payload);
  expect(await bucket("vault-a").get({ key: storageKey })).toBeNull();
  await blobStore.put({ ...put, bytes: Uint8Array.from([1]) });
  expect(await bucket("vault-a").get({ key: storageKey })).toEqual(Uint8Array.from([1]));
  expect(await local.get({ key: storageKey })).toEqual(payload);

  site.setting = "";
  expect(await isMediaRemote()).toBe(false);
  expect(await blobStore.get({ storageKey })).toEqual(payload);
  await blobStore.remove({ storageKey });
  expect(await local.get({ key: storageKey })).toBeNull();

  site.setting = "example_store";
  expect(await blobStore.sizeOf?.({ storageKey })).toBe(1);
  expect(create).toHaveBeenCalledTimes(1);
  expect(localFactory).toHaveBeenCalledTimes(1);
});

it("each provider, and each changed connection of one provider, gets its own store", async () => {
  const { blobStore, site, bucket, create } = liveSite();
  site.setting = "example_store";
  await blobStore.put(put);

  site.connections.set("example_store", { fields: { bucket: "pub", mediaBucket: "vault-b" }, secret: "fixture-secret" });
  expect(await blobStore.exists({ storageKey })).toBe(false);
  await blobStore.put(put);
  expect(await bucket("vault-b").get({ key: storageKey })).toEqual(payload);

  // A rotated secret alone rebuilds too; the same fields in another order do not.
  site.connections.set("example_store", { fields: { bucket: "pub", mediaBucket: "vault-b" }, secret: "rotated-secret" });
  await blobStore.exists({ storageKey });
  site.connections.set("example_store", { fields: { mediaBucket: "vault-b", bucket: "pub" }, secret: "rotated-secret" });
  await blobStore.exists({ storageKey });
  expect(create).toHaveBeenCalledTimes(3);
  expect(create.mock.calls[2]?.[0].credential?.secret).toBe("rotated-secret");

  site.connections.set("other_store", { fields: { mediaBucket: "vault-c" }, secret: "other-secret" });
  site.setting = "other_store";
  await blobStore.put(put);
  expect(await bucket("vault-c").get({ key: storageKey })).toEqual(payload);
  site.setting = "example_store";
  expect(await blobStore.exists({ storageKey })).toBe(true);
  expect(create).toHaveBeenCalledTimes(4);
});

it("concurrent first use builds one store", async () => {
  const { blobStore, site, create, loadSiteRegistry } = liveSite();
  site.setting = "example_store";
  await Promise.all([blobStore.put(put), blobStore.exists({ storageKey }), blobStore.sizeOf?.({ storageKey })]);
  expect(create).toHaveBeenCalledTimes(1);
  expect(loadSiteRegistry).toHaveBeenCalledTimes(1);
});

it("a failed load is retried, both with the same connection and with a fixed one", async () => {
  const { blobStore, site, create, loadSiteRegistry, bucket } = liveSite();
  site.setting = "example_store";
  loadSiteRegistry.mockRejectedValueOnce(new Error("registry not ready"));
  await expect(blobStore.put(put)).rejects.toThrow("registry not ready");
  await blobStore.put(put);
  expect(await bucket("vault-a").get({ key: storageKey })).toEqual(payload);

  create.mockImplementationOnce(() => providerRejected({ code: "invalid_request", message: "key rejected" }));
  site.connections.set("example_store", { fields: { mediaBucket: "vault-b" }, secret: "wrong-secret" });
  await expect(blobStore.put(put)).rejects.toThrow("refused its configuration: key rejected");
  site.connections.set("example_store", { fields: { mediaBucket: "vault-b" }, secret: "fixed-secret" });
  await blobStore.put(put);
  expect(await bucket("vault-b").get({ key: storageKey })).toEqual(payload);
});

it("a connection that stops passing the bucket checks or disappears is refused, never served from the cache", async () => {
  const { blobStore, site, local } = liveSite();
  site.setting = "example_store";
  await blobStore.put(put);
  site.connections.set("example_store", { fields: { bucket: "pub", mediaBucket: "PUB" }, secret: "fixture-secret" });
  await expect(blobStore.get({ storageKey })).rejects.toThrow("needs a 'mediaBucket' different from the connection's public 'bucket'");
  site.connections.delete("example_store");
  await expect(blobStore.get({ storageKey })).rejects.toThrow("has no saved connection");
  expect(await local.get({ key: storageKey })).toBeNull();
});

it("one operation stays on one provider even if the setting changes while it runs", async () => {
  const { blobStore, site, bucket, local } = liveSite();
  site.setting = "example_store";
  // A damaged (short) earlier write makes putIfAbsent take all three steps: write, size check, repair.
  const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", payload))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const key = `ws/west/blobs/${sha256.slice(0, 2)}/${sha256}`;
  const vault = bucket("vault-a");
  await vault.put({ key, bytes: Uint8Array.from([7]) });
  const head = vault.head.bind(vault);
  vault.head = async input => { site.setting = ""; return head(input); };
  await blobStore.putIfAbsent({ workspaceId: "west", sha256, bytes: payload });
  expect(await vault.get({ key })).toEqual(payload);
  expect(await local.get({ key })).toBeNull();
});

it("offers a staged writer only while the selected provider has one, and the writer stays on that provider", async () => {
  const { blobStore, site, local } = liveSite();
  const written: string[] = [];
  local.resolveStagedWriter = async () => async ({ key }) => { written.push(key); };
  const write = await blobStore.resolveStagedWriter?.({});
  site.setting = "example_store";
  expect(await blobStore.resolveStagedWriter?.({})).toBeUndefined();
  const openChunks = async function* () { yield payload; };
  expect(await write?.({ workspaceId: "west", sha256: digest, byteLength: payload.byteLength, openChunks })).toEqual({ storageKey });
  expect(written).toEqual([storageKey]);
});

it("files stored with an earlier remote provider stay readable after a restart, and can be deleted", async () => {
  const first = liveSite();
  first.site.connections.set("other_store", { fields: { mediaBucket: "vault-c" }, secret: "other-secret" });
  first.site.setting = "other_store";
  await first.blobStore.put(put);

  for (const setting of ["example_store", ""]) {
    // A new selection over the same buckets: nothing is remembered from before.
    const create = vi.fn<ObjectStoreProvider<null>["create"]>(({ settings }) => providerOk({ value: first.bucket(settings.bucket as string) }));
    const registry = createObjectStoreRegistry<null>({}, { seed: [{ id: "example_store", provider: { create } }, { id: "other_store", provider: { create } }] });
    const { blobStore } = selectMediaBlobStore({
      ...required, env: {}, local: () => first.local, ports: () => ({
        host: null, loadBundledRegistry: async () => { throw new Error("wrong registry"); },
        loadSiteRegistry: async () => ({ registry, refusals: [] }), readSetting: async () => setting,
        resolveSharedCredential: async ({ providerId }) => first.site.connections.get(providerId),
      }),
    });
    expect(await blobStore.get({ storageKey })).toEqual(payload);
    expect(await blobStore.sizeOf?.({ storageKey })).toBe(payload.byteLength);
  }

  first.site.setting = "";
  await first.blobStore.remove({ storageKey });
  expect(await first.bucket("vault-c").get({ key: storageKey })).toBeNull();
  expect(await first.blobStore.exists({ storageKey })).toBe(false);
});

it("an earlier provider that cannot be reached is reported by a read that found nothing", async () => {
  const { blobStore, loadSiteRegistry } = liveSite();
  loadSiteRegistry.mockRejectedValue(new Error("registry not ready"));
  await expect(blobStore.get({ storageKey })).rejects.toThrow("an earlier storage provider could not be checked");
  expect(await blobStore.exists({ storageKey })).toBe(false);
});
