---
'@jini-ai/cookie-consent': minor
---

Consent no longer refuses a deployment or export. `deploymentCheck` only authorizes and returns null; the new `deploymentWarnings` method returns the problems for the owner to see. The `deploymentRefusal` port is now optional and unused.
