---
'@jini-ai/cookie-consent': minor
'@jini-ai/core': minor
---

Owner decisions about trackers are kept in the consent policy. The new service method `decideHost` records Keep, Ask or Remove for a known host and publishes it without changing whether consent is on and without publishing an unpublished draft. `ConsentConfig` gains `hostChoices` and `enabledSource`; `siteConsentEnabled` resolves an automatic on/off against the site's held items.
