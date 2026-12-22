---
'@jini-ai/daemon': patch
'@jini-ai/core': patch
---

A page action refused because no tab is bound to the run now uses the host's wording from `createLostFrontendBindings().wrap`: the lost-binding message, or `frontend_disconnected (retryable)`. The refusal explanation also survives a copied descriptor. The call is still refused. Hosts using `createFrontendControl` and `wrap` need both packages updated.
