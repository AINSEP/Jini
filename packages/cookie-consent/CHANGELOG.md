# @jini-ai/cookie-consent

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

- Stable release of the 0.7.5 line: deep-pass cleanup, Tovu→Jini extraction and the fixes from the 0.7.5-next prereleases.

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
