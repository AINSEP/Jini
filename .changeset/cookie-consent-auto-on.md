---
'@jini-ai/cookie-consent': minor
---

Consent can switch itself on. Pass `{ hasHeldItems }` to `resolveSiteConsentActivation`, `createSiteConsentConfig` or `readSiteConsentAuthoringSettings`: while the owner has made no on/off choice, a site with a held item is on and a clean site stays off. An owner's explicit on or off always wins, and leaving the option out keeps today's behaviour.
