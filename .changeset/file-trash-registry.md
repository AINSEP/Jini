---
"@jini-ai/cms": minor
"@jini-ai/core": minor
"@jini-ai/admin": patch
---

Trash can keep its registry in JSON files an app already has (`@jini-ai/cms/trash/adapters/file-registry`), read in place with no migration. The host passes `withFileLock` and `writeJsonFileAtomicAsync` from `@jini-ai/platform/fs` as `io`. Retention can be `"forever"`, so entries stay until someone deletes them permanently; the list tool then reports no removal date, and the admin trash screens show "Kept until deleted". `daysRemaining`, `trashDaysRemaining` and the trash page's `retentionDays` can now be `null`.
