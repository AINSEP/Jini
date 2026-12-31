---
"@jini-ai/ui": patch
---

`ExecutionTab` takes an optional `extraTab` (`{ title, meta, content }`): a third segment on the Local CLI | API key switch for a host's own content. It is a view only. Selecting it saves nothing, does not call `onConfigChange` or `onModeSwitchClick`, and leaves the saved mode as it is. It stays reachable while Local CLI is unavailable and works with `apiKeyFirst`. Without the prop the switch has the two segments it always had. The new `ExecutionTabExtra` type is exported.
