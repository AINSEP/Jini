# Safe update rollout

The shared site updater already sequences approval, backup, migration readiness,
apply, live verification, and rollback. Keep those entry points for existing
adapters. Use the following contract when adding staged rollout support.

## Preflight and approval

A rollout plan identifies the current and candidate artifacts, affected resources,
migration compatibility, rollback target, health criteria, and the intended canary
scope. Resolve mutable release aliases to immutable artifact identities before
rendering the approval. Preflight returns one result per required check using
`passed`, `blocked`, or `unavailable`. Include a stable reason code and safe
operator guidance for each blocker. A missing result, timeout, or failed check
blocks execution. Approval binds to the plan and the exact target artifact.

Run read-only checks before requesting approval. Check permissions, capacity,
artifact availability, backup and restore capability, migration compatibility, and
health telemetry. Recheck revision and compatibility under the resource fence
before applying. A stale plan needs a fresh approval.

## Execution and recovery

1. Take a recoverable checkpoint and persist the plan, backup identity, and
   operation ID before the first change. Serialize mutations targeting the same
   installation or shared data store.
2. Apply to the isolated canary scope. An adapter must be able to attest its
   isolation, the candidate identity, and the previous artifact's availability.
   Hold promotion if isolation is unavailable. For shared data, require schema
   compatibility with both versions throughout the observation window.
3. Observe version, readiness, and application health using the approved
   thresholds and window. Missing observations stall promotion. A failed canary
   stops the rollout and triggers the recorded recovery policy.
4. Promote the candidate only after canary verification. Verify the promoted
   scope independently. Persist transition intent before invoking each adapter
   and reconcile actual adapter state by operation ID after interruption.
5. Roll back through the recorded artifact and checkpoint when verification
   fails. Restore data only when the checkpoint is valid for the observed state
   and the approved recovery procedure accounts for writes since capture.
   Escalate an ambiguous apply or failed rollback to guided repair.

The repair view should show the failing stage, observed version, affected
resources, checkpoint status, and eligible actions. Retry or resume an
idempotent stage only after confirming the observed state. Keep the resource
fence until recovery finishes or an authorized operator explicitly resolves the
incident. Other installations can proceed when they share no affected resource.

Provider adapters still need to supply resource isolation, durable operation
status, checkpoint restore, and health observations. Exercise failure and restart
at each transition with fake ports before verifying a provider canary against an
operator-selected target.
