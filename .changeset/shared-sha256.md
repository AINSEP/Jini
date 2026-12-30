---
"@jini-ai/core": patch
"@jini-ai/chat": patch
"@jini-ai/search": patch
---

`@jini-ai/core/primitives` exports `sha256Hex`, and chat and search use it instead of their own copies. Digests are unchanged.
