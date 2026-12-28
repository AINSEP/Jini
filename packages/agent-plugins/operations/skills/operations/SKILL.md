---
name: operations
description: Deliver and operate software with deployment, infrastructure as code, observability, incident response and recovery guidance.
---

# Operations

Use when a task changes deployments or infrastructure, investigates a live incident, or plans backup and recovery. Establish environment, access and rollback before changing anything.

## Route the work

- Delivery: rollouts, infrastructure and signals — `devops-delivery`, `infrastructure-as-code`, `observability-implementation`, `role-devops`
- Support triage and administrative escalation — follow [the support handoff workflow](references/support-handoff.md).
- Recovery: respond, restore and recover services — `incident-response`, `backup-strategy`, `disaster-recovery-planning`

Prove recovery through restore or rollback exercises and make telemetry useful to the person responding to the next incident.


<!-- ads:host-skills -->
## Host skills

- `jini-observability-boundaries` — Wire observability and error boundaries in Jini hosts. Use when choosing telemetry adapters, reporting unexpected failures, adding an error ID, or checking that instrumentation excludes user content.
- `staff-backend-changes` — Plan and verify staff-assisted schema, configuration, and workflow changes through reviewed, host-owned operations.
- `staff-operations` — Define or review a staff operations console, its permission tiers, and the dry-run and approval boundaries for assistant-assisted operations.
<!-- /ads:host-skills -->
