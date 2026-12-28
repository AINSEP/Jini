# Regional availability and recovery

Use active/passive within each enabled residency boundary. Each tenant has one home region and one write authority. A passive replica is optional and requires an approved destination in the tenant's residency boundary. Default to the configured home region with no cross-region replica until an eligible destination is recorded. If resilience requires copies and no second region is eligible, use in-region redundancy and disclose the remaining regional outage exposure.

Keep the residency allowlist in deployment configuration. Apply it to primary storage, queues, indexes, logs, model requests, evidence and backups as well as replication. Validate placement at provisioning, on configuration changes, and before routing or restoring. Keep tenant data in its permitted boundary during an outage. Keep encryption key access and provider processing under the same documented boundary.

## Service objectives

Use these proposed defaults for workloads enrolled in regional recovery. The deployment owner configures targets by workload and commits them externally after measuring feasibility.

| Objective | Default target | Measurement |
| --- | --- | --- |
| Availability | 99.9% per calendar month | Successful eligible requests divided by all eligible requests on critical read and write paths, measured per residency boundary. Count timeouts and server errors as failures. |
| Recovery time | 60 minutes | Elapsed time from first confirmed service impact to successful critical reads and writes in the promoted or restored region. |
| Recovery point | 15 minutes | Difference between failure time and the latest confirmed durable point from which the recoverable ordered history can be rebuilt. |

Alert on regional error-budget burn, replication lag approaching the recovery point target, and overdue restore verification. Record workload exceptions, ownership and evidence. Report gaps discovered during drills before making commitments.

## Failover and failback

1. Confirm impact using probes outside the failed region. Identify affected tenants and the remaining serviceable paths.
2. Verify destination eligibility, replica position, dependency readiness and the expected loss window. Escalate departures from the approved recovery plan to the incident commander.
3. Fence the old writer using a confirmed write lease or epoch change. If fencing cannot be established, hold writes until it can. Promote the passive region and reroute only the affected scopes.
4. Check durable reads, idempotent writes and queue processing before restoring normal traffic. Compare checkpoints and reconcile outstanding work against durable sources of truth.
5. Rebuild the former primary as a passive replica and allow it to catch up. Fail back in a scheduled window using the same fencing and verification sequence. Preserve the event timeline, measured loss and corrective actions.

## Restore drills

Run quarterly and after material storage or replication changes. Restore a point-in-time copy inside an isolated eligible environment. Verify data integrity, representative tenant operations, target confinement and recovery objectives. Reapply outstanding holds and erasure records before granting application access to a restored dataset. Document target, backup point, timing, results, discrepancies, and remediation owner. Live activation needs eligible regions, hosting capacity, routing and fencing adapters, and successful provider-backed drills.
