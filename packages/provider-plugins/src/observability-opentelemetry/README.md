# @jini-ai/provider-plugins/observability-opentelemetry

Independently installable OpenTelemetry provider for Jini's existing plugin host.
This package ships only `observability-opentelemetry`; vendor SDKs are bundled at build time.
It has no runtime, peer, optional, or other plugin dependencies and no install hook.
Installing the npm package does not activate the plugin.
Its agent setup face (skill and credential card) is not here: it ships as
`@jini-ai/agent-plugins/opentelemetry`.

Resolve `@jini-ai/provider-plugins/package.json` with Node's package resolver.
Discover `plugins/observability-opentelemetry/<package-version>/jini.plugin.json` beneath that root,
then use the existing preview/install/enable/configure flow and provider artifact loader.
The `./plugins/*` export exposes the same artifact files; no new loader is required.
The contribution remains `observability/opentelemetry`, contract version 1.

The provider implements `@jini-ai/observability`, exporting traces and metrics
to a host-configured OTLP/HTTP endpoint. Existing authentication and privacy behavior remains
with the provider. This server-only plugin has no browser consent adapter.

## What is sent

An error goes as `exception.type`, `error.code`, `exception.message` and `exception.stacktrace`.
Message and stack are masked first: keys, emails, phone numbers and home folders are hidden. A library
that quotes something a person typed inside its own error message still has that text sent. No prompt,
reply, conversation id or cost is sent, attribute names are a fixed list, and token counts go only when
the host passes `aiFields.tokens`.

## Exporter for the observability module

Hosts import `@jini-ai/provider-plugins/observability-opentelemetry/exporter`, which resolves to the
built artifact's module, so it needs no OpenTelemetry packages installed. Its `createOtlpExporter` is the `exporter` that `createObservabilityServer` takes, so the
module's export settings can send to any OTLP/HTTP collector: spans to `/v1/traces`, metrics to
`/v1/metrics` and errors to `/v1/logs` under the configured address. The one option is `serviceName`.
A batch is not retried. Each of its three requests is made even when another is refused, and the
batch then counts as dropped in full, including what did arrive.
Secrets are read through `resolveCredential` at each send. No redirect is followed, and a failure never
quotes the response.

Do not run it together with the provider above for the same service, or everything arrives twice.

Sources remain in `packages/provider-plugins/src/observability-opentelemetry`.
Both `build` and `prepack` call the existing single-plugin builder, using this package's
version for the generated artifact. Build output under `plugins/` is generated and uncommitted.
Reviewed LICENSE and NOTICE files belong to this distribution; the builder retains them
and bundled dependency licenses inside the artifact before computing its integrity.


The host must pass `exportEnabled: true` in provider factory options to permit outbound
observability. Missing permission denies export while preserving local admission. Resolve the
boolean using `observabilityExportAllowed` from `@jini-ai/observability`; runtime
eligibility remains separate from configuration and consent. Rebuild this standalone artifact
when its provider implementation changes; installed bundles do not read workspace sources.

Hosts may explicitly send selected, redacted log records with the exporter's
`exportLogs` method. The Prometheus adapters translate host-owned alert rules and
uptime checks into alert-rule and Blackbox Exporter scrape data. The host applies
those definitions, resolves the counter name used by its collector, and admits
public HTTPS uptime targets before adding them to the prober.
