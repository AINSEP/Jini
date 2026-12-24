---
"@jini-ai/agent-runtime": patch
"@jini-ai/daemon": patch
---

Antigravity (`agy`) one-shot runs now use `agy acp`, the same protocol as its live chat, instead of print mode.

- `agy` 1.6.0 or newer is needed. An older version is refused before launch with the installed version, the needed one and `agy update`; a version that cannot be read is allowed to try.
- Tool approvals do not change. A one-shot run approves a tool only with Full CLI access (`cliParity`, `bypass`, native tools not off), as print mode did; any other request is refused and shown in the chat. Live chat answers as before.
- Text and tool cards now arrive while the run works rather than at the end. Sign-in links are still redacted, now in one-shot and live ACP turns.

Adds `hasCliParity`, a `fixedPermission` ACP session option (`'allow-once' | 'reject'`) and a `headlessOneShot` runtime strategy.
- With `argvPromptVariants`, a one-shot run gets the richest variant (no argv size limit now) and a live turn keeps the base; `onSelected` reports which one was sent.
- `agy`'s ACP sign-in error is recognised by `isAntigravityAuthFailureText`, so hosts still show sign-in guidance.
