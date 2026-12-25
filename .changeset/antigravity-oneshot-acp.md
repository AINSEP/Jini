---
"@jini-ai/agent-runtime": patch
"@jini-ai/core": patch
"@jini-ai/daemon": patch
---

Antigravity (`agy`) one-shot runs now use `agy acp`, the same protocol as its live chat, instead of print mode.

- `agy` 1.6.2 or newer is needed. An older version is refused before launch with the installed version, the needed one and `agy update`; a version that cannot be read is allowed to try.
- A one-shot run refuses every permission request, also with Full CLI access, and shows it in the chat. Full CLI access (`cliParity`, `bypass`, native tools not off) still passes the skip flag, so what it covers runs without asking. Live chat answers as before.
- Text and tool cards now arrive while the run works rather than at the end. Sign-in links are still redacted, now in one-shot and live ACP turns.
- With `argvPromptVariants`, a one-shot run gets the richest variant (no argv size limit now) and a live turn keeps the base; `onSelected` reports which one was sent.
- Tool cards record what print mode recorded: a shell command by its command line. A call to the host's own tool server adds no second card unless it fails or is refused (a failed one that reached the host shows once in the chat, as the host's row), and neither does `agy` reading that tool's schema file; calls to other MCP servers show as `mcp__<server>__<tool>`. This applies to live chat too.
- `agy`'s ACP sign-in error is recognised by `isAntigravityAuthFailureText`, so hosts still show sign-in guidance.

Adds `hasCliParity`, the `refusePermissions` and `readToolFrame` ACP session options, the `readAcpToolFrame` agent definition field and a `headlessOneShot` runtime strategy.
