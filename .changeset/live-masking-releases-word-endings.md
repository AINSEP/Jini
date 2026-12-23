---
"@jini-ai/core": patch
---

Live key masking no longer holds back the last letter of an ordinary word (such as the "e" in "guide") when no key can start after the character before it. Keys split across chunks are masked as before.
