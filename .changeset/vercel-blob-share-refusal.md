---
"@jini-ai/core": patch
"@jini-ai/devops": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/plugin-catalog": patch
---

Say why a Vercel Blob share link is refused and what to use instead. A public Blob download cannot carry `Cache-Control: no-store` or `X-Robots-Tag: noindex`, so the link is still refused. `ArtifactStorePort` gains an optional `unverifiedMessage` that the share service shows in place of the generic verification refusal, and keeps when cleanup also fails. The Vercel plugin no longer suggests adding a Blob token for share links.
