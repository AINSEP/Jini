---
"@jini-ai/platform": patch
---

`sampleProcessPrivateMemory` on macOS now reads the physical footprint straight from the kernel
through one `osascript` call instead of `top`, which took about two seconds. The figure is the same
kind (not RSS). A process owned by another user now reads `null`.
