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
  - A host with consent off omits config and both assets, with no consent requests, cookie reads or policy reads per page. `renderScriptAssets({ scripts })` supplies ordinary script tags. The direct `createCookieConsent` API retains its older `banner: 'off'` anonymous mode for explicit library consumers; hosts need not boot that mode.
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

A document renderer emits `head` and `body` during construction. No consent code scans or rewrites finished pages or stored HTML. Existing unmanaged executable content remains unmanaged and must be disclosed in admin; full-document themes need an authored runtime slot before adoption. Provider-authored inert frames/templates remain supported.

Shared cached documents contain declarations and policy snapshots, never visitor choices or region. A live host can include `context: '/_consent/context'` in its page config. Before reading cookies, the core requests that URL once with `no-store`; the host reads published settings only and responds with `{ enabled, policy, regionMode }`, resolving trusted region and setting the region cookie there. A changed policy reloads the document before installing consent. Static exports omit `context`, use `evidence: { mode: 'local' }`, and explicitly copy local declared URLs and both runtime assets; JSON URLs are invisible to an HTML asset crawl.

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

### Reject parity

Reject and Accept appear in the same equal-width row in both regions, including the admin
preview. The engine applies the same locked layout, visibility and button sizing to both
controls after owner CSS. The opt-out region also shows the separate Do not sell or share action.
Blank or invisible action labels fall back to the default copy. The preferences panel also locks Reject.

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

## Auto-arming a site

Pass `hasHeldItems` with the site settings dependencies. It reports whether the site has a held
form, plugin script, declared script, managed video or known tracker. Use the same site-wide
evidence to resolve authoring and public settings. A site with held items arms automatically. A
clean site serves no banner or loader. An explicit owner choice wins immediately and bypasses
the evidence read. Existing published settings continue to apply. Before the first usable
policy loads, the document serves no banner and optional assets and embeds stay inert.
Aggregate `prepareConsentHtml({ html, scripts, trackerPolicy }).hasHeldItems` across the site's
published markup and theme/plugin declarations when preparing that evidence.
A removed plugin tag contributes no held item.

## Known trackers and managed video

`KNOWN_TRACKERS` and `matchKnownTracker({ host })` from `./site/trackers` classify dedicated
tracker hosts by category. The matcher accepts subdomains on DNS label boundaries. Shared hosts
such as `s.pinimg.com` and `c.bing.com` need additional evidence.
Inline bootstrap signatures cover common split URLs without executing the script.

Supply authored markup as `html` to `siteConsentDocumentAssets` at document construction and serve
the returned `html` with its head and body contributions. For a host-owned construction path,
`prepareConsentHtml({ html })` from `./site/managed-html` provides the same markup and findings.
Matching inline and external tags are stored whole in inert templates. The extension activates
them after an affirmative visitor choice grants their categories, and reloads on withdrawal.
Recognized video iframes use the managed functional placeholder. A disabled banner serves no
loader and reports `pausedTrackers` so an owner UI can explain how to resume tracking.

## Owner host decisions

The optional `trackerPolicy: { version: 1, hosts: { ... } }` lives in the consent revision's
configuration payload. Each normalized DNS key records a category and a `keep`, `ask`, or
`remove` decision. Keep permits ordinary delivery, Ask requires an affirmative visitor choice,
and Remove leaves the whole matching tag out of delivery. A specific host choice wins over the
curated parent host. For a single inline tag referencing multiple hosts, Remove wins and each
remaining Ask category must be granted.

Use `withTrackerHostDecision` from `./site/host-policy` to record an actual choice. It returns
the same policy object on a repeated choice. Save and publish changes through the existing
revision checks, and serve the published policy to the document runtime. Legacy revisions can
omit the field, and older settings editors preserve it when saving. Declaration readiness
merges the policy into its tracker findings, which are advisory for site deployment.
An unknown policy version cannot grant Keep. The v1 editor refuses to overwrite it.

## Privacy-page cookie list

`buildConsentCookieList` from `./site/cookie-list` takes the inventory's `declarations` and
`trackers`, plus cookie names and purposes explicitly supplied by the host.
A tracker row includes any additional purposes declared on scripts from that host.
It combines duplicate entries and omits removed trackers. Script paths exclude credentials, query strings
and fragments. The structured rows distinguish cookies, trackers and optional scripts.
Pass the rows to `renderConsentCookieList({ entries, format: 'html' })` or use `'markdown'` for
Markdown. Insert the generated section wherever the host renders its privacy page.

## Paused tracking while the banner is off

Use `ConsentDocumentAssets.pausedTrackers` from `./site/document-assets` for the owner notice.
Each paused host appears once, with its category and vendor. For example, when the array has
entries, show “Tracking is paused until you choose Keep or turn the banner on”.
Turning the banner on returns control to the visitor. Keep releases the matching authored
tag on the next render. Remove drops it. Regenerate declarations from the manifest so their
own consent requirements remain intact. The same rules apply to static exports.

## Boot before the first policy

An unavailable first policy leaves `embedConsentOff()` false. Live and static documents omit
the banner and loader, keep tracker tags inert and withhold conditional declarations.
Recognized video frames with `src` or lazy `data-src` use the managed functional placeholder.
A legacy marketing or analytics requirement remains in addition to functional consent.
