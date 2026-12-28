---
"@jini-ai/admin": patch
"@jini-ai/cms": patch
"@jini-ai/core": patch
"@jini-ai/devops": patch
"@jini-ai/integrations": patch
"@jini-ai/user-management": patch
---

Faster module loading: the large `exports` maps now use wildcard patterns. The same subpaths resolve to the same files, and private modules stay unimportable. Tools that enumerate `exports` keys directly will now see patterns.
