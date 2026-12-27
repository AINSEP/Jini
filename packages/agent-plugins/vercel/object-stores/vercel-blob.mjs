/**
 * @file Vercel Blob share-link store: the Vercel plugin's `ObjectStoreProvider` (provider id `vercel`,
 * so the share path resolves the saved `vercel` connection), contributing only `createArtifactStore`.
 *
 * A public Blob download cannot meet the share header policy: `put()` takes a content type and a cache
 * lifetime only, so neither `Cache-Control: no-store` nor `X-Robots-Tag: noindex` can be sent and
 * `verify` refuses the link. The check stays, and {@link UNVERIFIED_MESSAGE} says what to use instead.
 *
 * Wire format mirrors `@vercel/blob`'s `put()` and `del()` (an installed plugin has no npm
 * dependencies): `PUT {BLOB_API}/?pathname=<key>` and `POST {BLOB_API}/delete { urls }`, both with the
 * Blob store's read-write token. Every request goes through `kit.fetch` with the redirect guard, so
 * the token is never forwarded to another host.
 *
 * Unguessable without a random suffix: the key already carries the share's 16-letter (~91-bit) token
 * (`_share/<token>/<artifact>`) and anonymous readers cannot list a Blob store. A suffix would
 * also make the URL underivable from the key, and `delete` (revoke) receives only the key.
 *
 * Plain JS by owner decision (2026-09-29), like `targets/vercel.mjs`.
 */

/**
 * Structural copy of the `@jini-ai/core/contracts/site/devops-deploy` `ArtifactStorePort` (a plugin cannot import the
 * package that defines its host): the share-facing single-object store. The host proves the fit.
 * @typedef {{
 *   upload(required: { readonly key: string, readonly bytes: Uint8Array, readonly headers: Readonly<Record<string, string>> }, optional?: { signal?: AbortSignal }): Promise<{ url: string }>,
 *   delete(required: { key: string }, optional?: { signal?: AbortSignal }): Promise<void>,
 *   verify(required: { key: string, url: string, present: boolean, bytes?: number }, optional?: { signal?: AbortSignal }): Promise<boolean>,
 *   readonly unverifiedMessage?: string,
 * }} ArtifactStorePort
 */

const BLOB_API = "https://vercel.com/api/blob";
/** What the host shows when `verify` refuses a Blob link. */
const UNVERIFIED_MESSAGE = "Vercel Blob share links are refused: a Blob download cannot be given the `Cache-Control: no-store` and `X-Robots-Tag: noindex` headers a share link needs. Remove the Blob read-write token from the Vercel connection to keep a private ZIP download, then connect S3-compatible storage with a public address, or share from a server with a public HTTPS address, to get a link.";
/** Matches `@vercel/blob` 2.8.2 (`BLOB_API_VERSION = 13`, sent on every API call). */
const BLOB_API_VERSION = "13";
/** The smallest edge cache Blob allows, so a revoked link stops serving within about a minute. */
const BLOB_CACHE_MAX_AGE_SECONDS = "60";
/** `vercel_blob_rw_<storeId>_<secret>`: the store id names the public host, as `@vercel/blob` reads it. */
const BLOB_TOKEN = /^vercel_blob_rw_([A-Za-z0-9]+)_\w+$/;

/**
 * The Blob store's public origin. `new URL` lowercases the host, as Blob serves it.
 * @param {{ blobToken: string | undefined, kit: any }} required
 * @throws {DeployError} The token is missing or not a Blob read-write token; the message never echoes it.
 * @complexity O(token length).
 */
function storeOrigin(required) {
  const match = BLOB_TOKEN.exec(required.blobToken ?? "");
  if (!match) throw new required.kit.DeployError("Add a Vercel Blob read-write token to the Vercel connection to get share links.", 400);
  return new URL(`https://${match[1]}.public.blob.vercel-storage.com`).origin;
}

/**
 * One authenticated Blob API call. Errors carry only the operation and HTTP status, never the token,
 * key or a response body (which may echo either).
 * @param {{ kit: any, blobToken: string, path: string, op: string, init: RequestInit }} required
 * @complexity One request.
 */
async function blobApi(required) {
  const { kit, blobToken, path, op, init } = required;
  const headers = { ...init.headers, authorization: `Bearer ${blobToken}`, "x-api-version": BLOB_API_VERSION };
  const response = await kit.fetch(`${BLOB_API}${path}`, kit.redirectGuardInit({ ...init, headers }), { timeoutMs: kit.timeouts.UPLOAD });
  kit.assertNotRedirected(response, "Vercel Blob");
  if (!response.ok) throw new kit.DeployError(`Vercel Blob ${op} failed (HTTP ${response.status}).`, 502);
  return response;
}

/**
 * @param {{ key: string, kit: any }} required
 * The host validates the exact share key, including its token and suffix (a plugin cannot import core).
 * @throws {DeployError} Not a share artifact key.
 */
function requireKey(required) {
  if (required.kit.isShareArtifactKey?.({ key: required.key }) !== true) throw new required.kit.DeployError("Invalid share artifact key.", 400);
}

/**
 * True when Blob stored the object at exactly `origin/key`: no suffix, no other store.
 * @param {{ returned: unknown, origin: string, key: string }} required
 */
function isExactBlobUrl(required) {
  if (typeof required.returned !== "string") return false;
  const url = URL.canParse(required.returned) ? new URL(required.returned) : undefined;
  return url?.origin === required.origin && url.pathname === `/${required.key}` && !url.search;
}

/** @param {{ headers: Headers, name: string, directive: string }} required */
function hasDirective({ headers, name, directive }) {
  return (headers.get(name) ?? "").toLowerCase().split(",").some(value => value.trim() === directive);
}

/** A link is shareable only if the anonymous response meets the same policy as other deliveries.
 * Upload settings cannot establish what the provider serves on its public URL.
 * @param {{ response: Response, bytes?: number }} required
 */
function isShareDownload({ response, bytes }) {
  const { headers } = response;
  return response.status === 200 && Number(headers.get("content-length")) === bytes
    && /^application\/zip(?:;|$)/i.test(headers.get("content-type") ?? "")
    && hasDirective({ headers, name: "cache-control", directive: "no-store" })
    && hasDirective({ headers, name: "x-robots-tag", directive: "noindex" });
}

/**
 * The share-facing artifact store over one Blob store.
 * @param {{ blobToken: string, kit: any }} required
 * @returns {ArtifactStorePort & { binding: string }}
 * @complexity O(1) to build; each call is one request.
 */
function createBlobArtifactStore(required) {
  const { blobToken, kit } = required;
  const origin = storeOrigin(required);
  // `?download=1` is Blob's attachment URL, so the browser saves the ZIP instead of opening it.
  const shareUrl = (key) => `${origin}/${key}?download=1`;
  return {
    /** Core records this so revoke only deletes through the same Blob store the share was put in. */
    binding: origin,
    unverifiedMessage: UNVERIFIED_MESSAGE,
    async upload({ key, bytes }, options = {}) {
      requireKey({ key, kit });
      options.signal?.throwIfAborted();
      // Fetch accepts ordinary array buffers. Preserve the view bounds and copy only shared memory.
      const body = bytes.buffer instanceof ArrayBuffer
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(bytes);
      const response = await blobApi({ kit, blobToken, op: "upload", path: `/?pathname=${encodeURIComponent(key)}`, init: {
        method: "PUT", body, signal: options.signal,
        // `@vercel/blob` 2.8.2 `put()` always sends the access header; shares are public by design.
        headers: { "x-vercel-blob-access": "public", "x-content-type": "application/zip", "x-add-random-suffix": "0", "x-allow-overwrite": "1", "x-cache-control-max-age": BLOB_CACHE_MAX_AGE_SECONDS },
      } });
      const stored = await response.json().catch(() => ({}));
      if (!isExactBlobUrl({ returned: stored.url, origin, key })) throw new kit.DeployError("Vercel Blob stored the share under an unexpected address.", 502);
      return { url: shareUrl(key) };
    },
    /** Revoke. Blob's delete is idempotent: an already-absent URL still answers 200. */
    async delete({ key }, options = {}) {
      requireKey({ key, kit });
      await blobApi({ kit, blobToken, op: "delete", path: "/delete", init: {
        method: "POST", signal: options.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ urls: [`${origin}/${key}`] }),
      } });
    },
    /** Verify the delivered headers so the share service can revoke an unsuitable upload. */
    async verify({ key, url, present, bytes }, options = {}) {
      requireKey({ key, kit });
      if (url !== shareUrl(key)) return false;
      const response = await kit.fetch(url, { method: "HEAD", redirect: "error", signal: options.signal }, { timeoutMs: kit.timeouts.QUICK });
      if (!present) return response.status === 404 || response.status === 410;
      return isShareDownload({ response, bytes });
    },
  };
}

/** The module contract the host's object-store registry loads (`ObjectStoreProvider`). */
export default {
  /** Publishing needs only an API token; sharing requires the separate Blob token.
   * @param {{ credential: any }} required
   * @returns {boolean} Whether this connection can supply a Blob artifact store, without I/O.
   * @complexity O(token length).
   */
  acceptsArtifactCredential({ credential }, _optional = {}) {
    return typeof credential?.blobToken === "string" && BLOB_TOKEN.test(credential.blobToken);
  },
  /**
   * Blob holds share links only; site media stays on its configured store.
   * @returns {{ status: "rejected", error: { code: "not_configured", message: string } }}
   */
  create(_required, _optional = {}) {
    return { status: "rejected", error: { code: "not_configured", message: "Vercel Blob is used for share links only, not site media." } };
  },

  /**
   * @param {{ credential: Record<string, string | undefined> & { token: string }, kit: any }} required
   *   `credential.blobToken`: the optional Blob read-write token on the Vercel connection.
   * @param {Record<string, never>} [_optional]
   * @throws {DeployError} No usable Blob token; the share path then falls back to download-only.
   */
  createArtifactStore(required, _optional = {}) {
    return createBlobArtifactStore({ blobToken: required.credential.blobToken, kit: required.kit });
  },
};
