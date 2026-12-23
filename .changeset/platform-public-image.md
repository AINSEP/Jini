---
"@jini-ai/platform": minor
---

New `@jini-ai/platform/http/public-image`: `fetchPublicImage` downloads a public https image with every redirect and connection checked, a size and time limit, and the type read from the first bytes (PNG, JPEG, GIF, WebP). Refusals are `PublicImageError` with a code and a plain sentence.
