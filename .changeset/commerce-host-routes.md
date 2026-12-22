---
"@jini-ai/commerce": patch
---

The commerce host module now mounts the shop with `registerStorefront(router, web)`: the order API, the return and cancel pages, the checkout script and the product pages. If a host's buyer page renderer fails, the buyer still sees their order on a plain page. `@jini-ai/commerce/host` now needs `@jini-ai/cms` and `@jini-ai/http-kit` installed.
