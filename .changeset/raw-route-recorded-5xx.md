---
'@jini-ai/core': patch
'@jini-ai/cms': patch
'@jini-ai/user-management': patch
'@jini-ai/daemon': patch
---

Raw routes that answer their own 5xx after the failure was recorded now reach the client unchanged, with one incident record instead of two. New export: `markOwnedRouteAnswer`.
