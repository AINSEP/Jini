---
"@jini-ai/platform": minor
"@jini-ai/core": minor
---

Retire unused vault copying and archive capture, passphrase export writing, shell wrapping,
legacy positional key inspection, and unconsumed compatibility aliases. Remove unused terminal
helpers and duplicate credential types; require host-owned PTY resolution inputs.

Retain exports still imported by the CMS host, including archive restore, the legacy unbound sealer,
sealer conformance checks, the old provisioning planner, and FixedRootKeyKeyring.
