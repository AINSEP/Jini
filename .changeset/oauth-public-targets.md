---
'@jini-ai/oauth': patch
---

New opt-in refusal of private targets: `publicTargetsOnly` (with `allowedPrivateHosts`) on
`createOAuthUrlGuard` checks the URL, and `createOAuthPublicAddressPolicy` checks the resolved address
in `createDnsPinnedOAuthTransport`. Defaults are unchanged. Turn both on in hosts that let users add
their own OAuth or MCP servers, and in hosted or multi-user deployments.
