---
"@jini-ai/platform": patch
---

`openBrowser()` no longer lets a command-line program exit before the result arrives. The bounded
confirmation timer now keeps the process running until the launcher settles or the wait expires.
