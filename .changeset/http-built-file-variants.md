---
"@jini-ai/http-kit": patch
---

Opt in to build-manifest caching and negotiated precompressed copies when serving an admitted file with `sendFileResponse`. HTML and files without a matching build hash use `no-store`.
