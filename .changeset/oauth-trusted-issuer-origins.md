---
'@jini-ai/oauth': minor
---

`createIssuerBoundDiscoveryPolicy` accepts `trustedIssuerOrigins`: extra exact https origins per issuer
that the `same-origin` and `same-site` modes accept, for a provider that serves registration or another
endpoint from a second origin. Nothing changes without it, and there is no wildcard.
