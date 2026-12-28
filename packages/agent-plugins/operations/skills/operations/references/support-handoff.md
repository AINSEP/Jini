# Support triage and administrative escalation

1. Record the reported symptom, affected workspace, UTC time window, and the reporter's expected outcome. Use an existing case reference if available.
2. Use the authorized admin surfaces to check recent errors, run history, and service status within that workspace and time window. Record a safe error code or correlation ID and distinguish observed facts from the reporter's description. If the evidence is unavailable, say what the operator needs to collect.
3. Route isolated usage or configuration questions to support. Route repeated service errors, cross-workspace impact, or an unknown blast radius to incident response. Route recovery requests to an administrator with the affected resource, expected outcome, and verification steps.
4. Propose the smallest reversible corrective action. Use the host's confirmation flow for changes that require it. Any deletion requires a visible approval card. If a change cannot be applied, include the proposed action and verification steps for the authorized operator.

## Handoff fields

| Field | Include |
| --- | --- |
| Impact | Affected functionality, scope, and UTC time window |
| Evidence | Safe correlation IDs, error codes, and observations |
| Next action | Responsible role, action, and any required approval |
| Verification | What to check and how to tell whether service is restored |

Keep raw logs, credentials, private message content, and user records out of the handoff. Use the team's existing authorized case channel when sharing it.
