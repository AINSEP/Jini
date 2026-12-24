# Cloudflare — implementation notes

Host-specific notes moved out of the host's core comments (2026-10-22, vendor-to-plugins). The host describes these
behaviours generically; the vendor detail lives here.

- **Credentials.** `accountId` is HARD required for Pages publishes; a credential missing it fails with a
  `DeployError` naming the field. The optional Zone ID may be submitted blank, meaning "not provided".
- **Stored `projectName`.** Accepted and stored although, when written, the Pages target derived its project
  name from the publish call's label, not from stored config.
- **Account label.** No reviewed account field is read from the verify response; the account-label heal
  skips these credentials.
- **Security headers.** Root `_headers` is applied only when sent as its own upload field, never as an asset
  (see `lib/pages-upload.mjs`, `skills/cloudflare/references/pages.md`).
- **Forms receiver hides the sent form.** On 2026-10-19 a theme's `.oh-form form{display:grid}` kept a sent
  form on screen after the Cloudflare Worker's script set `hidden` on it; the host's form CSS now forces
  `[hidden]{display:none!important}`.
- **Public address (`lib/public-address.mjs`).** `resolvePublicUrl` runs before the site is rendered and its
  answer becomes the canonical link, `og:url` and sitemap, so it names a custom domain only when Cloudflare
  reports it live, using the publish poll's own rules (`lib/domain-status.mjs`: Pages domain `active`; Worker
  binding to this script, enabled, production, with an active certificate covering the name). Pages reads the
  project's domain list (one GET; the list rows carry the same `status`). Workers reads the account's Worker
  domains, keeps this script's own bindings, then reads certificate packs from the zone each binding names
  (`zone_id`), once per zone, so no configured zone is needed. At most 5 names are checked, ordered requested
  name first, then shortest, then alphabetical (never API order); wildcard and platform names are skipped.
  Three answers: live, not live (falls back, with a note), or no answer. No answer (429, 5xx, timeout,
  network error, unreadable body, incomplete list) is retried once after 1 s; a 403, 404 or other refusal is
  an answer of "cannot confirm" and is not retried. A refusal of one zone's certificate read passes only that
  name over and the next name is still checked; a 401 or 403 there adds a note asking for Zone → SSL and
  Certificates → Read, another refusal the ordinary "not confirmed" note. A requested domain that is not the
  one used is named even when another live domain is used; an unrequested pending or refused one beside a
  live one stays quiet. `lib/api.mjs` and the host `fetch` never retry, so these
  do not stack. A fallback to pages.dev or workers.dev never fails a publish that works without the lookup;
  the workers.dev subdomain is read only on fallback, so its refusal still applies there and nowhere else.
  The reason a domain was passed over rides on the publish result as `providerMetadata.publicAddressNotes`
  (set from `resolvePublicUrl`, delivered by a wrapper around `publish` in `createTarget`, used once).
