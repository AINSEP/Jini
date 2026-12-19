---
"@jini-ai/cms": minor
---

Add an optional `mode: "full" | "structure-only"` body field to the theme duplicate route. `structure-only` asks the host's duplication service to copy templates and structure without stylesheets or style tokens; an unknown mode is refused with `mode must be 'full' or 'structure-only'`.
