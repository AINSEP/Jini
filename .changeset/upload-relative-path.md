---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
"@jini-ai/chat": minor
---

Files dropped inside folders now keep their relative path through upload and claim (`relativePath`), so same-named files stay apart. The upload route refuses absolute paths, `..` segments and control characters.
