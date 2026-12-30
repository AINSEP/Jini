---
"@jini-ai/core": patch
"@jini-ai/user-management": patch
"@jini-ai/devops": patch
---

Member delete, disable and enable, export revoke, and newsletter subscription create and import no
longer set `requiresConfirmation`. In a host with no execution delegate that prompt could never be
answered and the call waited until it timed out. The host's approval policy is now the only card.
A host that runs its own `ExecutionDelegate` and wants a card for these tools wraps them with
`applyApprovalPolicy`. `members_disable`, `members_enable` and `site_share_revoke` now declare
`confirmation: 'policy'`.
