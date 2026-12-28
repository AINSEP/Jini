---
"@jini-ai/http-kit": minor
---

Local access takes new host options: `requireLoopbackPeer`, `refuseOriginPaths`, `caseInsensitiveAuthority`, `credentialExemptRoutes`, `jsonBodyPolicy.exemptRoutes` and `requiredRoutes`, `refusalCodes` and `refusalBody`, and exports `hasLocalAccessShellCookie`. Defaults are unchanged. Two refusal codes are added: `ORIGIN_FORBIDDEN` and `PEER_NOT_LOOPBACK`.
