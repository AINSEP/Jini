---
"@jini-ai/core": patch
---

A call to a tool with an object input schema that sends no input is now read as `{}` instead of being refused. `null`, arrays, strings and numbers are still refused, and missing required fields are still reported.
