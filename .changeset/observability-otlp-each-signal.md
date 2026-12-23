---
'@jini-ai/provider-plugins': patch
---

The OTLP exporter sends errors and metrics even when the collector refuses another signal of the same
batch.
