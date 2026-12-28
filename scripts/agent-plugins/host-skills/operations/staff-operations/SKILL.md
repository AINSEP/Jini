---
name: staff-operations
description: Define or review a staff operations console, its permission tiers, and the dry-run and approval boundaries for assistant-assisted operations.
---

# Staff operations console

Use the existing operations plugin and the host's shared identity, authorization, chat, and tool-card services. The console is a staff-only surface. It starts with an explicit environment and scope selector, a scoped status summary, and an assistant workspace. Show each operation's target, current status, preview, approval state, and audit reference. Staff access comes from verified host identity and active membership, with explicit grants per operation and target.

| Tier | Self-serve operations | Approval boundary |
| --- | --- | --- |
| Observer | Read authorized status summaries and redacted diagnostics | No writes |
| Operator | Observer operations, scoped dry runs, and catalogued reversible non-production writes | Production writes, deletes, access changes, and operations outside the catalog require review |
| Reviewer | Review changes within a separately granted scope and approve an exact preview | No self-approval and no implicit execute grant |

The host checks authorization before preview, approval, execution, or disclosure of an earlier result. Tool visibility, plugin enablement, role labels in chat, and model output confer no authority. The same operation gate applies to console actions and tool calls. Default to dry run. Preview uses scoped reads or a disposable test target and returns intended effects, affected resources, risks, and verification steps. Preview cannot commit target changes.

The host permits self-serve execution only for explicitly catalogued reversible non-production operations. Default the self-serve catalog to empty. The deployment owner configures eligible operations and scopes. Production writes require independent approval. Every assistant delete requires a visible, actionable approval card before execution, including in non-production. When the card is unavailable, halt the delete. Bind approval to the operation, target, requested parameters, and previewed revision, with expiry and replay protection. On drift or changed inputs, require a new preview and approval.

Record the authenticated actor, target scope, operation, policy result, preview reference, approval reference, and execution outcome in the host audit trail. Keep raw customer data and credentials out of the conversation and audit metadata.

## Integration acceptance

Validate tenant and environment isolation, tier enforcement, side-effect-free dry runs, rejected stale approvals, and the visible delete card in the host. Validate both approving and denying from a real staff session. The deployment owner supplies staff identity claims, grants, targets, audit storage, and the live console route.
