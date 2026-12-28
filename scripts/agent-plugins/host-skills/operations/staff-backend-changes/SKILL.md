---
name: staff-backend-changes
description: Plan and verify staff-assisted schema, configuration, and workflow changes through reviewed, host-owned operations.
---

# Staff backend changes

Apply the staff operations policy. Use only typed, catalogued host operations. When a host adapter is missing, produce a change proposal for human review. Keep generic shell commands, arbitrary SQL, arbitrary workflow execution, and secret values outside this tool surface.

| Change | Preview | Verify |
| --- | --- | --- |
| Schema migration | Resolve a reviewed migration artifact and its current schema version. Rehearse on disposable representative data, including existing records. Report lock, compatibility, backfill and recovery expectations. | Check schema version and application compatibility, validate constraints and representative reads and writes, and compare backfill totals. |
| Configuration | Validate against the configuration schema, resolve target and expected revision, and show a redacted diff. Reference secrets by identifier. | Read back the revision, check effective settings and health, and confirm the audit record. |
| Workflow definition | Validate the proposed definition and references, report trigger and authority changes, and simulate with synthetic inputs. | Confirm the installed definition revision and run its validation checks without starting a production job. |

Each adapter exposes preview and verification separately from apply. The host should apply only an approved immutable artifact against its expected revision, through the corresponding engine service. Every preview identifies the actor's scope, target revision, artifact digest, planned effects, verification, and recovery method. Use expand, migrate, and contract as separate changes when older application versions still depend on the old schema. Destructive steps require their own visible approval card. Require verified backup and restore readiness where a schema change risks durable data loss.

The host should serialize conflicting writes and persist operation identity with its result. Retry using the same operation identity after checking current authorization and stored execution state. After an uncertain result, read target state and reconcile before attempting any write again. Stop on revision drift, mismatched approval, or unexpected verification results. Record partial progress and use the reviewed recovery plan under the same authorization rules. Report success only after verification passes.

## Integration acceptance

Exercise denied actors, concurrent revisions, repeated requests, failed verification, and interrupted execution against disposable infrastructure. The deployment owner supplies adapter targets, change artifacts, recovery constraints, and a safe staging environment.
