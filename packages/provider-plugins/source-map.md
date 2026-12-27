# Provider plugins source map

## OpenTelemetry exporter

`src/observability-opentelemetry/exporter.ts` encodes OTLP signals using the
OpenTelemetry SDK. The exporter subpath loads the server bundle under
`plugins/observability-opentelemetry`, which embeds the SDK. The library build
produces the subpath's `exporter.d.ts`, and the package file list excludes its
unbundled JavaScript so a production install resolves the SDK from the bundle.
The separately exported port and its supporting modules still ship in `dist`.
