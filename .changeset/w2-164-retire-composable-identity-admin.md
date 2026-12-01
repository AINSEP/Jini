---
"@jini-ai/user-management": minor
---

Retire the unused composable identity admin implementation and its five public subpaths:
`./admin`, `./admin/react`, `./admin/adapters/http`, `./admin/adapters/memory`, and
`./admin/conformance`. Their descriptors, controllers, models, ports, adapters, lazy
screens, and conformance helpers are removed together, without forwarding stubs.

Hosts use the live `@jini-ai/user-management/react` Users, Members, and Login APIs,
`@jini-ai/admin/roles/Roles`, and the existing identity/member/HTTP service entries.
Both checked repositories have no production imports of the retired subpaths.
This is an owner-authorized pre-1.0 API removal; restoration references and the
removed behavior inventory are in `development/cut-log/w2-164.md`.

Untested locally; CI pending.
