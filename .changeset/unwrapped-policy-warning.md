---
"@jini-ai/core": patch
---

Registering a tool whose approval is `confirmation: 'policy'` without `applyApprovalPolicy` now logs a warning, because it runs with no approval card.
