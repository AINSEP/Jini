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
  canonical, `og:url` and the sitemap. At most 5 domains are checked, stopping at the first that passes.
  A check has three answers. Live and not live are Vercel's verdict (`misconfigured` false or true); a
  refusal or a missing domain (403, 404, any other 4xx) or a redirect also counts as not live, because
  asking again would not change it, and the next domain is tried. Unknown is a rate limit (429), 408, a
  5xx, a timeout, a network error, or a body with no verdict: it is asked once more after
  `VERCEL_DNS_RETRY_WAIT_MS` (through the kit's `sleep`), and if it is still unknown the checks stop
  there, so one bad moment cannot move a live site to another domain's address by luck. No check ever
  fails the publish. Nothing confirmed: `<project>.vercel.app`, else the first custom domain (no new
  refusal). A domain behind a proxy that Vercel reports as misconfigured stays on `<project>.vercel.app`.
- **Public address notes.** When a custom domain was passed over for `<project>.vercel.app`, `resolvePublicUrl`
  keeps plain-words notes (which host, which address was used instead, publish again) and `publish()`
  adds them as `providerMetadata.publicAddressNotes` on every result it returns. The host passes
  `providerMetadata` through to the publish tool result, so the assistant sees them; the host's own
  publish message and card do not show it. The notes never change `status` or `statusMessage`. A site with
  no `<project>.vercel.app` name gets no note: it uses its custom domain as before, so nothing switched.
- **Base path.** Served at the root, so no base path is set.
- **Deploy poll.** A publish blocks on Vercel's deployment poll (up to about a minute).
- **Errors.** No code path puts `credential.token` into a `DeployError` message (verified when core's
  adapter boundary was written); core's message-only boundary holds regardless.
- **Share links (Vercel Blob).** `object-stores/vercel-blob.mjs` is the plugin's artifact store for site
  export share links, registered through `jini-object-stores.json` as provider `vercel` so the share path
  resolves the saved Vercel connection. **A Blob link is currently always refused.** A share link needs
  `Cache-Control: no-store` and `X-Robots-Tag: noindex` on the anonymous download. A public Blob upload
  takes only a content type and a cache lifetime (`put()` in `@vercel/blob` 2.8.2; the lifetime is at
  least 60 seconds and is served as a public max-age), so neither header can be set. The store still
  uploads, verifies with an anonymous HEAD (exact size, `application/zip`, both directives), and the
  share service removes the upload when that fails; `unverifiedMessage` tells the person why and what
  to use instead. Without the optional `blobToken` credential field the share is download-only. Wire
  format mirrors `@vercel/blob` 2.8.2 `put()`/`del()` (API version 13, `x-vercel-blob-access: public` on
  put) and has not been exercised against live Vercel. The store's binding is its Blob origin, so revoke
  only deletes through the store the share was put in.
  No random suffix: the host-validated `_share/<token>/` key is the unguessable part and `delete` only gets the key.
  Sharing requires the host kit's `isShareArtifactKey` predicate; an absent predicate refuses every key.
