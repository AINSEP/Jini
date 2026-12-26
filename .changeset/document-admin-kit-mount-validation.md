---
"@jini-ai/admin": patch
---

Since 0.7.55, mounting an admin kit provider with a partial kit fails, even if the host force-casts the kit to satisfy TypeScript. Run `assertAdminKit` on the actual kit you pass to the provider and supply the bindings it reports as missing. Omit the `chat` or `mediaProviders` sections entirely when the host does not use them.
