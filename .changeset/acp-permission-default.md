---
"@jini-ai/agent-runtime": minor
---

An ACP session with no `permissionMode` now allows each tool request once, as the runtime
definitions already treat an omitted mode. Pass `permissionMode: 'restricted'` to reject.
