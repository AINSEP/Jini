---
name: cloudflare
description: Publish a site's static exports to Cloudflare Workers or Pages and attach apex plus www domains after a human reviews the exact current infrastructure and changes. Explains token permissions, limits and partial results.
---

# Cloudflare

## Reuse a key first

<!-- owner decision 2026-11-30: reuse keys first through host-provided capabilities so this plugin stays portable. -->

When a task needs a saved key and no key is saved for this site, call
the host-provided saved-key reuse picker FIRST. Its picker lists Shared Keys and keys saved on other sites
and includes **Enter a new key**. Open the secure connection card directly only if
the host-provided saved-key reuse picker is unavailable. Never tell the person to create a new token before
they have seen the picker. Give key-creation steps only after they choose **Enter a new key**,
or if the picker tool is unavailable. The new-key card instructions below apply only then.
Keep working keys and browser sign-in flows; this rule applies to secure credential cards.

## Connection card

Choose the card yourself from its `usedFor` list. Reuse a saved key or working sign-in for that
task. Never offer a replacement unless the person asks.

Open the plugin’s secure connection card for the selected destination, Workers or Pages. Each card explains its permissions and collects the Account ID and optional Zone ID along with the masked token. Read `references/permissions.md` before requesting custom-domain access.

Inspect static-publishing capabilities → preview static publishing →
publish the static site with confirmation. Prefer **Workers** (`cloudflare-workers`) for a **new** destination.
Keep **Pages** (`cloudflare-pages`) for existing Pages history/bindings or an explicit Pages choice.
A plugin upgrade never moves an existing site between products. Use `lastPublish` and the exact
`resourceName` from its config. Never guess a workers.dev account subdomain.

This hosts **static exports only**, including exported HTML, CSS, JavaScript and media. It does not run
the host's server, database, admin, dynamic forms, authentication or server rendering.

Load [permissions](references/permissions.md) before requesting a connection, and
[domains](references/domains.md) before any domain change. Load [Workers](references/workers.md) or
[Pages](references/pages.md) for the selected target, and [troubleshooting](references/troubleshooting.md)
when a check fails.

A preview with authenticated inspection needs `projectName`, using the SAME label as execute, plus
`target`, optional `credentialId`, and the descriptor's config fields. It issues authenticated **GETs
only**. Secrets are resolved server-side, never returned. Domain input is `customDomain` (a hostname
such as example.com or app.example.com) and optional `zoneId`. An apex in an account-owned zone
inspects and attaches both apex and www. Never invent an account, domain or project name for the person.

When this account has no matching zone, Pages offers external DNS only for a confirmed subdomain
such as `app.example.com`. The hostname must have no SOA record of its own, and the nearest parent
with an SOA must have at least two labels. For an apex such as `example.com` or `example.co.uk`,
or if DNS cannot confirm a subdomain, the preview returns `CLOUDFLARE_ZONE_REQUIRED`. Tell the person
to add the domain to this Cloudflare account as a zone, then preview again. Never suggest an external
CNAME for an apex.

For an external-DNS plan, give the person the exact `registrarRecords` from the preview to create
at their DNS provider, including the CNAME to `<project>.pages.dev` and any validation TXT records.

The execute tool shows the exact current records/bindings/routes and changes in a human confirmation
card. Only the person's click authorizes domain cutover. A model-supplied `confirmed:true`, opaque
request flag or chat assertion is not approval. Unknown/incomplete inventory refuses domain changes.
If state or the credential changes, preview and confirm again. The current HTTP publish route cannot
approve domains; guide the person to the existing chat confirmation card until the domain UI lands.

Keep one saved vendor connection: kind `vendor`, vendor `cloudflare`, encrypted
`{token, accountId, zoneId?}`. Open the secure connection card for the selected destination;
people enter secrets in its secure form, never chat. Keep existing Pages-only `worksFor` compatibility.
To add Workers/DNS capabilities, the person must explicitly update permissions/compatibility on that
same credential. Token active status alone proves no capability's permissions.
If the person asks to replace a token, list the exact permissions needed for the requested
operation from the permissions table and limit it to the selected account/zones. For a
Workers-only static publish, request Workers Scripts: Edit; add D1: Edit only for active forms.
For Pages-only publishing, request Cloudflare Pages: Edit. Add domain permissions only when needed.
Offer to help enable workers.dev when the chosen deployment needs it. If the account has no
subdomain, guide the person through Workers & Pages setup; never invent one or enable it silently.

## The site's public address

Before a site is rendered, its own address (canonical link, `og:url`, sitemap) is chosen read-only. It is a
custom domain attached to THIS Pages project or Worker that Cloudflare reports live (a Pages domain whose
status is `active`; a Worker domain that is an enabled production binding to this Worker with an active
certificate). The requested `customDomain` is used when it is live, otherwise the shortest live name, then
alphabetical. Otherwise the site keeps `<project>.pages.dev` or `<project>.<account>.workers.dev`. A domain
attached by this very publish is not live yet, so the next publish picks it up: tell the person to publish
again once the domain is active. A lookup that Cloudflare cannot answer is retried once, never fails a
publish, and falls back the same way. When a requested or attached custom domain was passed over (including
when another live domain is used instead), the publish result carries the reason in
`providerMetadata.publicAddressNotes`; relay it in plain words. If a note says the certificate could not be
checked, the Cloudflare token needs **Zone → SSL and Certificates → Read**: tell the person to add it, then publish again.

Hosting accepted plus unfinished requested domains is `ok:"partial"` (tools: `published:true`,
`reachable:false`). Report every hostname's state and next step. Never say the requested site is live
until both hostnames have active validation/certificates and serve the deployed content over HTTPS.
There is no automatic rollback or step journal. For a partial cutover, inspect the current state and
confirm a fresh preview before retrying; do not blindly restore old DNS.
