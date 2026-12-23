---
'@jini-ai/core': patch
'@jini-ai/cms': patch
---

Check a settings group reset against the same keys the reset clears. `@jini-ai/core/settings` exports `listNamespaceResetKeys`, and a reset at a scope a dedicated setting does not have is no longer refused.
