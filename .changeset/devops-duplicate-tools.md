---
"@jini-ai/devops": minor
---

`jini-host-checks duplicate-tools` (and `findDuplicateTools` in `@jini-ai/devops/host-checks`) fails an app's CI
when it declares its own command for something Jini already ships, listing every duplicate. Exceptions need a reason.
