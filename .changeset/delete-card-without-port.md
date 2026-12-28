---
'@jini-ai/daemon': minor
---

Behaviour change: a Claude or Codex run with full CLI access and the person's own MCP servers on is now refused with `DELETE_APPROVAL_UNAVAILABLE` when the host passed no approval port, because nothing could show the delete approval card. Both are on by default, so this covers runs that state no permissions. Pass `nativeDeleteApproval` (on `createLocalNodeDaemon`, pass `approvalCards`), or report the user's card-waiver setting through `readAgentBehavior`.
