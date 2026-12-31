---
"@jini-ai/admin": patch
"@jini-ai/chat": patch
"@jini-ai/core": patch
---

A browser's own `fetch` now works everywhere a port holds it. It was called as a method of the object
that stored it, which browsers reject with `Illegal invocation`: a tab stream opened with headers never
attached, and a host passing `window.fetch` to the chat transport, the BYOK turn, the A2UI action
poster, the attachment validator or the embed widget's stream transport saw every request fail.
`@jini-ai/core/contracts/runtime/testing` adds `browserLikeFetch`, a test `fetch` with that rule.
