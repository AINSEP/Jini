---
"@jini-ai/daemon": minor
---

`createFrontendControl` exposes `hasAttachedSession({ runId })`: a read-only check of whether a live frontend session is currently bound to that run. A host can use it to advertise frontend tools only to runs that have an attached browser tab, instead of offering capabilities that would fail the moment they were called.
