# @jini-ai/cookie-consent

## 0.7.70

- Support site-specific tracker lists and report consent decisions and service purposes for rendered pages.

## 0.7.65

- The corner button that reopens the cookie banner now sits on the same side as the banner (the host placement, or the right corner by default) instead of always bottom-left. On narrow screens, where the banner always opens at the bottom, the button is at the bottom too, including for a top bar.

## 0.7.49

- Retry loading the consent policy on the next request if no policy has loaded yet. Concurrent requests share one read.

- Cookie Consent warns while the published privacy page still carries the "ADD YOUR CONTACT EMAIL" prompt; it does not block publishing. Unmanaged content without a file name is now listed by its tag, so each finding says where it is.

## 0.7.48

- Update HTML parsing and serialization to parse5 8.1.1.

## 0.7.47

- Consent can switch itself on. Pass `{ hasHeldItems }` to `resolveSiteConsentActivation`, `createSiteConsentConfig` or `readSiteConsentAuthoringSettings`: while the owner has made no on/off choice, a site with a held item is on and a clean site stays off. An owner's explicit on or off always wins, and leaving the option out keeps today's behaviour.

- New `./site/cookie-list` export: `cookieListHtml` builds a cookie and service list for the privacy page from the consent policy. The features asset shows its date in the viewer's time zone.

- Known trackers are held until consent, even when nobody declared them. A declared script for a listed host now gains that host's category, and with the banner off it stays paused (readiness code `KNOWN_TRACKER_PAUSED`) until `hostChoices` says `keep` (a kept tracker loads without asking, whatever category was declared); `heldWhenConsentOff: false` no longer releases it. The new `holdTrackerTags` helper (`@jini-ai/cookie-consent/site/hold-trackers`) holds pasted tracking tags in page HTML without changing their bytes.

- Owner decisions about trackers are kept in the consent policy. The new service method `decideHost` records Keep, Ask or Remove for a known host and publishes it without changing whether consent is on and without publishing an unpublished draft. `ConsentConfig` gains `hostChoices` and `enabledSource`; `siteConsentEnabled` resolves an automatic on/off against the site's held items.

- New `@jini-ai/cookie-consent/trackers` entry point: a list of known tracker hosts with their consent categories.

- Consent no longer refuses a deployment or export. `deploymentCheck` only authorizes and returns null; the new `deploymentWarnings` method returns the problems for the owner to see. The `deploymentRefusal` port is now optional and unused.

- Reject is offered beside Accept in every region, including opt-out, and the banner CSS locks both buttons to one size. The action buttons now take their font size from the banner, so a button-only font size in Custom CSS no longer applies to them.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Hold nonessential declared scripts by default when the consent banner is off.

- **Action needed:** With the banner off, non-necessary declared scripts are now held. To keep delivering them, turn the banner on, mark only essential scripts necessary, or set `heldWhenConsentOff: false` to deliver them without consent.

- Publish authored examples for saving and publishing consent settings.

- Declare the served browser script exports as packed assets.

## 0.7.6

### Changes

- Simplify how consent-readiness checks bound the declarations they inspect.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add site consent settings, revisions, validation, readiness checks, regional policies, and privacy-page templates.
- Move consent tools and analytics forwarding behind injected host names and reporters.

## 0.7.2

## 0.7.1

## 0.7.0

### Patch Changes

- 6c7a785: `@jini-ai/cookie-consent/plugins` also exports `parseConsentContributions`, `consentBridgeContribution` and `declaredScriptsContribution`: pure rules for a plugin's schema-2 consent contribution file (region readers, browser bridges and declared scripts). Unknown kinds are skipped; loading and activation stay with the host.

## 0.6.19

- Released with the fixed `@jini-ai/*` group; no changes of its own.

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13
