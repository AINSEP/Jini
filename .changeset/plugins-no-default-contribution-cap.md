---
"@jini-ai/plugins": patch
---

`createPluginContributionCapture` no longer applies a default limit of 128 contributions, so a plugin with hundreds of tools is captured whole. A limit applies only when the caller passes `maxContributions`.
