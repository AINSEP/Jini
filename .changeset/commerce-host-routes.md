---
"@jini-ai/commerce": patch
---

The commerce host module now mounts the shop with `registerStorefront(router, web)`: the order API, the return and cancel pages, the checkout script and the product pages. If a host's buyer page renderer fails, the buyer still sees their order on a plain page. The host passes `mountJsonRoute` (from `@jini-ai/http-kit`) and `productServing` (the page functions of `@jini-ai/cms/public-http/routes/site`) in `web`.
