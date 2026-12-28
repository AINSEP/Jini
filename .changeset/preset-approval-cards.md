---
'@jini-ai/server': minor
---

`createLocalNodeDaemon` can show the delete and payment approval card. Pass `approvalCards: createApprovalCards({ personForRun, resolvePerson })` from the new `@jini-ai/server/approval-cards` subpath (optional peers `@jini-ai/mcp` and `@jini-ai/ui`), and have the host chat render MCP-UI cards that post to `APPROVAL_CARD_ANSWER_PATH`. Only the signed-in person a card was raised for can answer it. A host that drives its own executor spreads `daemon.approvalPorts` into it.
