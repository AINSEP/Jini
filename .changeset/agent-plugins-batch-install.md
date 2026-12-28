---
'@jini-ai/agent-plugins': patch
---

Add `installAgentPluginBatch`, which installs many packages with one installed-identity read, and `readAgentPluginArchiveIdentity`, which returns a package's id and version without extracting it. A host can bind the new `identityAdmissionBatch` port to the plugin host's `withInstallIdentityBatch` so batched installs and bundled seeding read its identities once per batch.
