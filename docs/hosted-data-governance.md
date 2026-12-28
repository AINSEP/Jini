# Hosted data governance

Apply these controls to hosted data, including copies in logs, model context, exports, replicas, and backups. Record each dataset's owner, purpose, legal basis where applicable, classification, subprocessors, storage regions, retention trigger, duration and deletion method. An unlabeled dataset is restricted to inventory and review until its owner classifies it. Apply all relevant rules to mixed datasets.

| Class | Examples | Handling |
| --- | --- | --- |
| Public | Approved published documentation | Publish through the designated approval process. |
| Internal | Nonpublic procedures and synthetic operational fixtures | Limit access to staff with a business need. |
| Sensitive business | Customer content, contracts, unpublished pricing, operational records | Limit access to authorized roles and scope. Review exports and approved processors before transfer. |
| Personal data | Contact details, account identifiers, identifying telemetry | Minimize collection and access, record purpose and lawful basis, and include derived or pseudonymous copies where people remain identifiable. |
| Secrets | Credentials and access tokens | Use managed secret storage. Keep values out of logs, model context and audit exports. Rotate at exposure and on the applicable schedule. |

## Retention and disposal

The data owner approves the retention schedule before collection. Use purpose-based expiry starting at the recorded trigger, such as collection, closure, or contract end. Configure clocks for primary records, replicas, indexes, telemetry and backups. A legal hold records a basis, owner, scope and review date. It suspends disposal only for that scope. Track deletion attempts through completion, including processor acknowledgments. Isolate backups from routine access and expire them on schedule. Reapply outstanding deletions and holds before restoring data to service. Track exceptions with owners and review dates.

## Data subject requests

Log receipt and statutory due date in a restricted case register. Confirm jurisdiction and request type. Verify identity proportionately and establish authority for representatives. Find the subject's records through the dataset inventory and ask relevant processors to act. Review third-party information, exemptions and legal holds before providing access, portability, rectification, erasure or restriction. Deliver the response through a verified channel. Record the outcome, rationale, timing, and processor confirmations. For GDPR, respond within one month where applicable and notify the requester within that period of any lawful extension and its reasons.

## Control mapping and evidence

| Control | Mapping | Evidence |
| --- | --- | --- |
| Inventory, purpose, access boundaries, and processor agreements | GDPR Articles 5, 6, 28 and 30, SOC 2 CC6 | Approved inventory, agreements and access review records |
| Retention, deletion and rights handling | GDPR Articles 5 and 12–22, SOC 2 confidentiality criteria when in scope | Disposal records, redacted case summaries and exception reviews |
| Incident handling, continuity and safeguards | GDPR Articles 32–34, SOC 2 CC7 and availability criteria when in scope | Response records, exercise results and restore verification |
| Change approval and evidence integrity | GDPR Article 5(2), SOC 2 CC8 | Reviewed changes, audit retention settings and dated evidence samples |

Keep evidence access-controlled, timestamped and attributable. Prefer references and aggregate proofs to raw payloads. Assign control owners and review evidence quarterly and after material changes. Production adoption requires owner-approved schedules, jurisdiction review, an evidence store and validated processor procedures. This mapping supports implementation and audit preparation.
