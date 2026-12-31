# @jini-ai/cookie-consent

Cookie consent with no dependencies and no vendor code. It has five parts:

- a consent-state contract that any banner can drive,
- a state/context browser client (`dist/client.min.js`) and optional features asset (`dist/extensions.min.js`),
- a banner renderer that returns plain strings, with owner CSS,
- web-standard receipts (`Request` → `Response`),
- open plugin slots.

Vendors (analytics, ads, region lookups) plug in from their own packages.

## Install

```sh
npm install @jini-ai/cookie-consent
```

## Standalone use

Render on the server (or at build time), serve both browser assets and mount the receipt endpoint. The `./client.min.js` and
`./extensions.min.js` exports are browser script files, not Node modules.

```ts
import { renderBanner } from '@jini-ai/cookie-consent/render';

const { head, body, problems } = renderBanner(
  { mode: 'jini', client: { contract: 1, policy: '2026-10-26', regionMode: 'auto' }, copy: { privacyPolicyUrl: '/privacy' } },
  { clientSrc: '/consent/client.min.js', extensionSrc: '/consent/extensions.min.js', evidence: { mode: 'durable', endpoint: '/_consent' } },
);
// Put `head` in <head> and `body` at the end of <body>. Serve
// Serve the package assets client.min.js and extensions.min.js at those two URLs.
```

```ts
import { handleReceipt } from '@jini-ai/cookie-consent/server';
import { createConsentFileRecords, createNodeConsentFiles } from '@jini-ai/cookie-consent/node';

const store = createConsentFileRecords({ directory: './consent-receipts', files: createNodeConsentFiles({ atomicWrite }) });
// POST /_consent, with request.url built from the site's PUBLIC origin:
const response = await handleReceipt({ request, ports: { store, policy: () => '2026-10-26', ids: () => crypto.randomUUID(), now: Date.now } });
```

- **Modes:**
  - `jini` is the built-in banner.
  - `headless` is your own banner. It drives `window.jiniConsent` (`get`, `allows`, `set`, `subscribe`, `open`, `setOpen`).
  - With the banner off, the site runtime omits the browser consent assets and delivers only declared scripts with no `consent` field or with `necessary` as their sole category. This applies to live and static pages and to the export asset list. Turn the banner on to gate optional scripts on consent, or set `heldWhenConsentOff: false` in the site policy to deliver all declared scripts without consent. The direct `createCookieConsent` API retains its `banner: 'off'` anonymous mode.
- **Evidence:**
  - `durable`: a grant only takes effect once the server has stored its receipt.
  - `local`: the record stays in the browser (static export, Electron, `file:`) and is labelled as browser-only.
- Denial applies before any network call. Global Privacy Control or DNT turns off analytics and marketing (including anonymous analytics), and nothing can turn them back on. The receipt response never sets a cookie.
- Choices use `jini_choices`, separate from the older CMS engine's HttpOnly `jini_consent`. Old cookies are never imported as consent; returning visitors choose once under this engine. Hosts may expire the old host-only cookie when switching engines.
- **Server-side gate:** `readConsent({ cookieHeader, policy, regionMode }, { secGpc, dnt, anonymous })` from `./server`. Hosts bypass consent reads when disabled; explicit anonymous consumers may pass `anonymous: true`. The historical `gpc` state/receipt field records the effective GPC-or-DNT opt-out.
- **Inert tags:**
  - `<script type="text/plain" data-consent-category="analytics">` runs only once its category is allowed.
  - `<iframe data-consent-category data-src>` loads only once its category is allowed.

A runnable example is in `examples/cookie-consent-standalone` (it includes a slow fake vendor that shows queueing).

## Declared scripts and document slots

Declarations carry URLs, never script bodies:

```ts
import type { DeclaredScript } from '@jini-ai/cookie-consent';

const scripts = [
  { src: '/scripts/menu.js' },
  { src: '/scripts/stats.js', consent: ['analytics'] },
  { src: 'https://example.com/pixel.js', consent: ['analytics', 'marketing'] },
] satisfies readonly DeclaredScript[];
```

Pass them as `client.scripts`. Omitted `consent` runs automatically, including external URLs, with no warning. Several categories mean all must be effectively allowed: `api.allows({ consent: ['analytics', 'marketing'] })`. Grants wait for durable receipts; scripts start in eligible array order once. Withdrawal cancels pending starts and reloads when arbitrary executed code cannot be stopped.

A document renderer emits `head` and `body` during construction. No consent code changes a finished page or stored HTML on its own. The one exception is a helper the host calls itself, `holdTrackerTags` (below). Other unmanaged executable content remains unmanaged and must be disclosed in admin; full-document themes need an authored runtime slot before adoption. Provider-authored inert frames/templates remain supported.

### Known trackers

`KNOWN_TRACKERS` (`./trackers`) lists tracker hosts. A declared script for one is held for its category even without `consent`, and with the banner off it stays paused until the owner's `hostChoices` say `keep`.

`holdTrackerTags({ html }, { choices })` (`./site/hold-trackers`) does the same for tags pasted into page HTML. It wraps each matching `<script>`, `<noscript>`, `<iframe>`, `<img>`, `<embed>`, `<object>` or fetching `<link>` element in the inert `<template>` the client activates. The element's bytes are unchanged, and nothing else in the page is changed, moved or serialized again. An inline script matches only when it contains a listed loader URL, and is held as a whole. It runs after consent instead of at page load, so other code that calls a function the snippet defines (such as `fbq()` or `hj()`) fails until then. Tags built at run time from pieces, and inline event attributes, are not detected.

Shared cached documents contain declarations and policy snapshots, never visitor choices or region. A live host can include `context: '/_consent/context'` in its page config. Before reading cookies, the core requests that URL once with `no-store`; the host reads published settings only and responds with `{ enabled, policy, regionMode }`, resolving trusted region and setting the region cookie there. A changed policy reloads the document before installing consent. Static exports omit `context`, use `evidence: { mode: 'local' }`, and explicitly copy local declared URLs and both runtime assets; JSON URLs are invisible to an HTML asset crawl.

## Cookie list

`cookieListHtml({ config, updatedAt }, { held })` (`./site/cookie-list`) returns a section for the privacy page: the choice cookie, the known trackers in `held` or `hostChoices`, and the declared scripts, each with when it loads. It does not detect cookies that code sets itself. The date is written in UTC; the features asset rewrites it in the viewer's time zone.

## Plugin slots

The slot set is open. Each kind is a string. A contribution for a kind that no slot defines yet waits until `defineSlot` arrives. Every register or inject call takes `(required, optional)` objects.

- **Browser adapters** (`kind: 'consent-adapter'`, category `functional` | `analytics` | `marketing`). There are two forms:
  - Lazy: `{ id, kind, category, src, config }` goes in the page config's `plugins`, and the module at `src` is imported on grant, or for cleanup in off mode when `supportsAnonymous: true`.
  - Live: the module is pushed before or after the client loads:

    ```js
    (window.jiniConsentQueue ||= []).push({ id: 'stats', kind: 'consent-adapter', category: 'analytics',
      grant({ config, state, signal }) { /* start the vendor */ return { revoke() { /* stop it */ return true; } }; } });
    ```

  In off mode `allowed.analytics` is always `false`; `state.analyticsLevel` is `anonymous` (or `none` under GPC/DNT). Adapters must read `state.analyticsLevel` (`none` | `anonymous` | `full`). Only adapters declaring `supportsAnonymous: true` can run in off mode. Anonymous means no cookies/localStorage/sessionStorage created, no cross-page identifier, person profiles, IP geolocation, replay or form-input capture. Adapters remove their own leftover identity at anonymous/none levels; off-mode adapters may be imported for this cleanup without a grant. Hosts must pass the server decision to collectors; a browser payload never sets its own level.

  If `revoke()` returns false (or is missing), the page reloads so that it ends up clean.
- **Banner/CMP bridges** (`kind: 'consent-bridge'`) provide `mount({ api, doc })`, optionally returning a disposer, or a `src` module. The built-in banner uses this same lifecycle. An outside CMP maps its events into `api.set`; receipt and privacy-signal restrictions still apply.
- **Server region resolvers** (`kind: 'region-resolver'`). There are two forms:
  - Live: `resolve({ request })`.
  - Data only: `{ header, usValues }`. `REGION_SLOT` turns this into a header resolver.

  `resolveRegion` takes the first definite answer. A resolver that throws or times out, or no resolver knowing the answer, gives `strict`. An unknown region always gets the strict banner, with Reject on the first layer. There is no geo file.
- **Any other kind:** call `createPluginRegistry({}, { slots: [mySlot] })`, or `registry.defineSlot({ slot })` at any time.

## Editing the banner CSS

Owners can write any selector under `#jini-consent`, `.jini-consent` or `.jini-consent-reopen`. The compiler handles bad input like this:

- A bad rule is dropped and reported in `problems`. The other rules still apply.
- A syntax error drops only the custom CSS. Appearance tokens still apply.
- Text whose contrast is below 4.5:1 drops only the root colors.

Some selectors are refused, so that Reject always looks like Accept:

- attribute selectors,
- structural pseudo-classes (`:first-child`, `:not`, ...),
- pseudo-elements,
- `+` and `~`.

An engine parity block is always added after the owner's CSS. `compileConsentCss({ css, tokens })` (from `./render`) gives an editor the same result as the live page. The admin preview renders with `preview: { region }` and puts `htmlAttrs` on the preview iframe's `<html>`.

## Size

`dist/client.min.js` owns state and the live context request; `dist/extensions.min.js` owns the banner binding, declared-script loading and bridges. The extensions asset keeps a 4,608-byte gzip ceiling and the client asset 4,672 bytes (it also hands each adapter call the storage purge); the build prints both measured sizes. At this revision they are approximately 4.5 KB and 1.8 KB gzipped. Serve both for the built-in banner or declarations; a headless ESM host may import only the pieces it uses.

## Public site lifecycle

`createSiteConsentRuntime({ host, config }, optional)` from `@jini-ai/cookie-consent/site/runtime`
assembles the existing document owner and HTTP handlers. Construct it once in the host's
composition root, then mount it on any number of apps. Consent dependency identity owns the
publication snapshot; each app mount gets its own receipt store and rate limiters.

The returned bindings provide `applySiteCookieConsent`, `readSiteVisitorConsent`,
`siteReceiptAllowsAnalytics`, `readSiteAnalyticsProof`, `siteConsentPlugins`,
`siteConsentDocumentAssets`, and `siteConsentExportAssets`. The host injects transport mounts,
lazy request facts, response operations, receipt storage/ids, clock/scheduling, limiters,
asset loading/hashing, theme discovery and redacted diagnostics. No server framework, CMS
implementation, filesystem or diagnostics package enters this universal entry point.

Preserve laziness in request facts: an off-mode publication must not read the consent cookie.
Only the readiness mount needs a host async-error adapter; the consent route handlers retain
their existing refusals, cache headers, and correlated public failure responses.

### Preparing pages for consent

Pass authored `html` along with the site's declarations to `siteConsentDocumentAssets`. Use its returned `html` in the document and insert the usual `head` and `body` contributions. The optional `reason` is for the owner. The runtime does not edit theme files or intercept completed responses.

For site-wide activation before the first request or static export, call `prepareConsentPage` from `@jini-ai/cookie-consent/site/hold-trackers` on the site's pages. Pass `html`, `scripts`, `pluginScripts`, and the revision's `config`. Use `videoPlaceholder` or `formNeedsConsent` for resources supplied outside the markup. Return whether any page has `hasHeldItems` from the settings reader's existing callback. An explicit enabled value wins. A revision using the automatic setting carries `enabledSource: 'default'`.

```ts
const trackers = [...KNOWN_TRACKERS, ...additionalTrackers];
const options = { trackers, choices: config.hostChoices };
const findings = pageConsentFindings({ html, scripts, pluginScripts }, options);
const services = cookieList({ findings });
```

Use the same tracker list for the service, runtime and inventory. Pass just the replacement array to replace the defaults. The findings API reports listed hosts and optional declarations. It does not execute scripts. Dynamically computed addresses and first-party code that expects a paused vendor global need verification in the actual theme.
