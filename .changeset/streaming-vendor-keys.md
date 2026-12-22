---
'@jini-ai/core': minor
'@jini-ai/diagnostics': patch
---

`createStreamingRedactor({ vendorKeys: true })` masks provider key shapes and private key blocks while
still returning text during `push`, so a live reply can be cleaned of keys the host does not know.
It can be combined with `exactSecrets`. `redactVendorKeys` is the batch form; the vendor key list now
lives in core and `redactSecretShapes` uses it.

For hosts: a run of 4096 or more key characters that contains a key prefix (for example a long base64
blob starting with `eyJ`) is masked live but not in the batch result; `maxHold` raises that limit.
