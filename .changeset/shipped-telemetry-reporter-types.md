---
'@jini-ai/provider-plugins': patch
---

Publish `dist/telemetry-reporter`, which the shipped OpenTelemetry contract types import. A host's type check no longer fails on the missing module or silently reads the type as `any`.
