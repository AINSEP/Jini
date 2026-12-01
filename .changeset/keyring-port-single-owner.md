---
"@jini-ai/core": minor
"@jini-ai/integrations": minor
---

`KeyringPort` has one owner, `@jini-ai/core/contracts/vault`: `@jini-ai/integrations/secrets`' `KeyringPort` is a type alias of it and credential sets use the core type directly, so `activeKey` always takes the `{}` options argument and a host's one keyring plugs into every seam unadapted. Callers of a zero-argument `activeKey()` pass `{}`; implementations with a zero-argument `activeKey` still satisfy the port. No crypto behaviour changes.
