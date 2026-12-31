---
"@jini-ai/core": patch
"@jini-ai/cms": patch
"@jini-ai/admin": patch
---

Apply the CMS `posts-published-at.sql` migration before saving editorial publication dates on posts and imports. Existing posts can still be listed and saved before migration. Future dates use scheduled publishing.
