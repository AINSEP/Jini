---
"@jini-ai/cms": minor
---

The post and page title limit is now a host option (`maxTitleLength` on the post tool host and on `createPostAgentToolCatalog`; 200 when omitted). The update tool's schema no longer declares a maximum, so an unchanged over-long title can still be saved, and the server's refusal names the limit. A duplicated entry's generated title is shortened to fit the limit.
