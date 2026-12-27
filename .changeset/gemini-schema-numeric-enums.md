---
'@jini-ai/agent-runtime': patch
---

Gemini tool calls now get numbers back for numeric enums inside arrays, unions and references. The schema sent to Gemini also keeps `allOf` fields and resolves any local `$ref`.
