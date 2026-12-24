---
"@jini-ai/agent-runtime": minor
"@jini-ai/daemon": minor
---

Antigravity now applies one approval rule to every launch form: its own tools run only with Full CLI access
(`cliParity` together with `permissionMode: 'bypass'`). Before this, a live chat approved tool requests that a
one-shot run refused. A refused request now shows in the chat as a failed tool call.

If your host sends only `permissionMode: 'bypass'`, live Antigravity tool requests are now refused. Pass
`cliParity: true` to keep them.

New exports and options: `hasCliParity` in `@jini-ai/agent-runtime/native-tool-policy`, and
`approvalsNeedCliParity` on `attachAcpSession`.
