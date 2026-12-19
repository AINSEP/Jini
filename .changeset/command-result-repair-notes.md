---
"@jini-ai/core": minor
"@jini-ai/daemon": minor
---

Remove `withNormalizationNotes` from `@jini-ai/core`. Keep the tool payload intact and present the notes from `normalizeToolInput` separately. Batch items now expose these as `notes` next to their result or error.

Completed daemon tool executions keep repairs in `normalizationNotes`, not in `output`. MCP carries them on a private symbol until the wire edge, which adds the notes metadata and one text block. BYOK exposes them as `notes` beside the handler payload.
