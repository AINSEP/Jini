---
"@jini-ai/core": minor
---

Remove `withNormalizationNotes` from `@jini-ai/core`. Keep the tool payload intact and present the notes from `normalizeToolInput` separately. Batch items now expose these as `notes` next to their result or error.
