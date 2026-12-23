---
"@jini-ai/commerce": patch
---

`@jini-ai/commerce/host` adds `createCommerceModule(host)`: the store as one mounted module, with its
checkout runtime, payment webhook route, settlement worker, public catalog reader and `close()`.
A store that was never enabled runs no store migration. `express` is needed by this entry as an
optional peer.
