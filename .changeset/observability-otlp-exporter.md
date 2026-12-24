---
'@jini-ai/provider-plugins': minor
---

Add `createOtlpExporter` (`@jini-ai/provider-plugins/observability-opentelemetry/exporter`): the exporter
the observability module's export settings turn on, for any OTLP over HTTP collector. It sends spans,
metrics and errors (type, code, masked message and stack), reads secrets through `resolveCredential`,
follows no redirects, and never quotes a response. Do not run it together with the OpenTelemetry adapter
for the same service, or everything arrives twice.
