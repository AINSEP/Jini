---
"@jini-ai/diagnostics": minor
---

New entry `@jini-ai/diagnostics/observability/routes`. `mountObservabilityRoutes` gives the app's mount function one
`ServerRoute` per read the reader has, plus a clear route and a browser measurement route when asked. The routes check
no sign-in: the app's mount function checks each route's `access`.
