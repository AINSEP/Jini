# Governance ADR Index

Machine-scannable registry of active cross-cutting rules. Implementation agents read this file to determine which governance ADRs apply to their current working set by matching target file paths against scope globs.

| ID | Title | Enforcement | Scope Globs | Status | File |
|---|---|---|---|---|---|
| GOV-ADR-001 | Observability keeps one method per signal (no single `track({ type })`) | DEFAULT | `packages/core/src/contracts/observability.ts; packages/provider-plugins/src/observability-*/**; packages/diagnostics/src/observability/**` | ACCEPTED | `GOV-ADR-001-observability-per-signal-methods.md` |

<!-- Add new entries above this line. Keep sorted by ID. -->

<!--
Example row (do not leave uncommented without a real ADR file):
| GOV-ADR-001 | No direct DB access from rendering layer | DEFAULT | `src/templates/**; src/views/**` | ACCEPTED | `GOV-ADR-001-no-db-in-templates.md` |
-->
