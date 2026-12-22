---
"@jini-ai/cms": patch
---

Saving HTML to a document-format page now converts it and stores the HTML in one transaction, so a failure can no longer leave a skeleton page behind. The route's `defaultPageSkeleton` dependency is no longer read.
