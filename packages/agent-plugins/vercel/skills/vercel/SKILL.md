---
name: vercel
description: Publish the site's static export to Vercel with the workspace's own saved token. Covers the token, the optional team, the project name, how a publish reaches the live address, Deployment Protection, and what each failure means in plain words.
---

# Vercel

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

Open the plugin’s **Connect Vercel** card through the host. It links to token creation and explains account/team access. The hosting save flow verifies and seals the token.

The workflow applies to any host: inspect static-publishing capabilities shows whether a
token is saved, preview static publishing comes first, and publish the static site with confirmation
publishes once the person confirms. `ok: "partial"` means not reachable yet: never call it failed or live.
This file is what is particular to Vercel.

- **Token:** an access token from https://vercel.com/account/tokens. Save it with the plugin card above.
- **Share links:** Vercel Blob cannot currently serve a share link: its downloads cannot carry the
  no-cache and no-indexing headers a share needs, so the export is refused. Do not ask the person for a
  Blob token. If one is saved and they want a share, have them remove the optional **Blob read-write
  token** from the card (the export is then a private download) and, for a link, connect S3-compatible
  storage with a public address or share from a server with a public HTTPS address. A link issued from
  Blob earlier can keep serving for up to a minute after revoke (Blob's edge cache); if revoke says
  deletion is not verified yet, retry it after a minute.
- **Team (optional):** the publish config's `teamId` puts the project under a Vercel team instead of the
  personal account. Leave it out for a personal account; a blank one is refused.
- **Project name:** the project name, lowercased with hyphens (up to 80 characters). Publishing again
  updates the same project.
- **Security headers:** this plugin writes them into a root `vercel.json`; a `vercel.json` in the site
  itself is replaced.
- **Production, every time:** each publish is a production deployment, so it updates the live site
  (its custom domain, or `<project>.vercel.app`), not a preview.
- **Public address:** the canonical link, `og:url` and sitemap use the site's own custom domain when it
  is attached to the Vercel project, verified, and Vercel reports its DNS as set up. Otherwise they use
  `<project>.vercel.app`. With several such domains the shortest name wins (`example.com` before
  `www.example.com`), then alphabetical order. A domain that is verified but whose DNS is not set up yet
  is skipped, so after the person fixes the DNS they publish again to switch the address. If Vercel
  cannot be asked (a rate limit, an outage, a timeout) the check is retried once after a short wait, and
  if that fails too the publish still succeeds with `<project>.vercel.app`: publishing again retries.
  Whenever a custom domain is passed over this way, the publish result carries plain-words notes in
  `providerMetadata.publicAddressNotes` (which domain, which address was used instead, what to do);
  tell the person what they say. Redirecting, wildcard, branch-only and unverified domains are never used.
- **Only changed files upload.** Files go up one by one, keyed by their fingerprint. If Vercel says some
  are missing when the deployment is created, the host sends exactly those and tries once more.
- **Deployment Protection:** new Vercel projects often require a Vercel login to view. The host detects that
  and reports the link as protected rather than live.

## Failure messages and what to tell the person

| Message | Meaning | Next step |
|---|---|---|
| `Vercel token is required.` | No token in the saved credential. | Call the host-provided saved-key reuse picker FIRST (Shared Keys, other sites, or **Enter a new key**); open the secure connection card directly only if the picker tool is unavailable. |
| `You don't have permission to create a project.` | The token cannot create projects (often the wrong team). | Check the token's scope or the `teamId`. |
| `Deployment is protected by Vercel. ...` | The site is up but behind Vercel's login. | In Vercel, turn off Deployment Protection for the project, or add a custom domain. |
| `Vercel deployment failed.` | Vercel refused the build after upload. | Retry once; if it repeats, check the deployment log in the Vercel dashboard. |
| `... attempted to redirect an authenticated request ...` | Something between the host and Vercel redirected the call; the host refused to send the token on. | Retry later; if it repeats, check the server's network or proxy. |
| `Vercel returned a non-JSON response.` / `fetch timed out after ...` | Vercel or the network had a hiccup. | Retry in a minute. |
