---
"@jini-ai/core": minor
"@jini-ai/observability": patch
---

Local redaction (`redactText`, `redactLocalText`, `redactJsonValue`) now masks every value held in a list, object or cookie pair under a secret name, not only a plain `name=value`. `redactSecrets` takes `containersOnly: true` for that subset of its rules.
