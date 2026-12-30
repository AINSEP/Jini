---
"@jini-ai/devops": minor
---

`typescript`, `eslint`, `@typescript-eslint/parser` and `eslint-plugin-sonarjs` are now optional peers, so installing the package no longer installs them. Apps that run the source checks must add them: `typescript` for `jini-first` and `./host-checks/ast`, and all four for the complexity checks in `./host-checks` (and `jini-host-checks`) and for `./generated-app-checks`. A missing library is reported by name.
