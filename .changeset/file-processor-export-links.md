---
"@jini-ai/file-processor": patch
---

PDF and Word exports keep `http`, `https` and `mailto` links, in the body and in headers and footers. Script links are still removed. Text and highlight colors written as `rgb()` or as a basic color name are kept as well.
