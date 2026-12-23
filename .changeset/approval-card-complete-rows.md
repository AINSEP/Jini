---
"@jini-ai/ui": patch
---

`toolApprovalConfirmation` takes an optional second argument, `{ detailsAreComplete: true }`, for hosts whose own rows already cover the arguments. It drops the "Not shown above" row; the full input stays under the raw view, and long text left out of the rows is still shown. The default is unchanged.
