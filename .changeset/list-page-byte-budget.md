---
"@jini-ai/core": minor
---

`pageFromOverfetch` and `pageFromArray` take `maxBytes` to cut a page by output size as well as row count. Only whole rows are returned, with the cursor for the first one left out; a single row larger than the budget is returned alone.
