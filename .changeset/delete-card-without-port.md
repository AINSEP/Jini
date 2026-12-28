---
'@jini-ai/daemon': patch
---

A run that states full CLI access with the person's own MCP servers on is now refused with `DELETE_APPROVAL_UNAVAILABLE` when the host passed no approval port, because nothing could show the delete approval card. Pass `nativeDeleteApproval`, or let the user turn on the setting that waives the card.
