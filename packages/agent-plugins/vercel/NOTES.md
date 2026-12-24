# Vercel — implementation notes

Host-specific notes moved out of the first host's core comments (2026-10-22, vendor-to-plugins). Core describes these
behaviours generically; the vendor detail lives here.

- **Account label.** The verified account label is the Vercel `username`.
- **Project name.** The publish label seeds the Vercel project name (sanitized by `safeVercelProjectName`).
- **Security headers.** Rendered into a root `vercel.json` from the publish's `responseHeaders`
  (`targets/vercel.mjs`).
- **Public address.** `resolvePublicUrl` (`targets/vercel.mjs`) reads the project's verified, production,
  non-redirecting domains (`GET /v9/projects/<name>/domains`; refuses more than 100, or none). It drops
  branch and wildcard domains, then prefers a custom domain over `<project>.vercel.app`. Custom domains
  are tried shortest name first, then alphabetically (never in API order), and one wins only if
  `GET /v6/domains/<domain>/config` says `misconfigured: false`: `verified` on the domains list means
  ownership, not that DNS points at Vercel, and an unconfirmed domain would put another host's address in
  canonical, `og:url` and the sitemap. At most 5 domains are checked, stopping at the first that passes. Any
  failure of a check (denied, rate limited, redirected, not JSON, timed out) counts as "not confirmed" and
  never fails the publish. Nothing confirmed: `<project>.vercel.app`, else the first custom domain (no new
  refusal). A domain behind a proxy that Vercel reports as misconfigured stays on `<project>.vercel.app`.
- **Base path.** Served at the root, so no base path is set.
- **Deploy poll.** A publish blocks on Vercel's deployment poll (up to about a minute).
- **Errors.** No code path puts `credential.token` into a `DeployError` message (verified when core's
  adapter boundary was written); core's message-only boundary holds regardless.
- **Share links (Vercel Blob).** `object-stores/vercel-blob.mjs` is the plugin's artifact store for site
  export share links, registered through `jini-object-stores.json` as provider `vercel` so the share path
  resolves the saved Vercel connection. It needs the optional `blobToken` credential field (a Blob
  store's read-write token); without it the share falls back to download-only. Wire format mirrors
  `@vercel/blob` 2.8.2 `put()`/`del()` (API version 13, `x-vercel-blob-access: public` on put) and has
  not been exercised against live Vercel yet. The store's binding is its Blob origin, so revoke only
  deletes through the store the share was put in.
  No random suffix: the host-validated `_share/<token>/` key is the unguessable part and `delete` only gets the key.
  Sharing requires the host kit’s `isShareArtifactKey` predicate; an absent predicate refuses every key.
  Verify is an anonymous HEAD of `<store>.public.blob.vercel-storage.com/<key>?download=1` checking
  exact size and `application/zip`.
