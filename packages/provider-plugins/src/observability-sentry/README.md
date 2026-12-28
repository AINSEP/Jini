# @jini-ai/provider-plugins/observability-sentry

Independently installable Sentry provider for Jini's existing plugin host.
This package ships only `observability-sentry`; vendor SDKs are bundled at build time.
It has no runtime, peer, optional, or other plugin dependencies and no install hook.
Installing the npm package does not activate the plugin.
Its agent setup face (skill and credential card) is not here: it ships as
`@jini-ai/agent-plugins/sentry`.

Resolve `@jini-ai/provider-plugins/package.json` with Node's package resolver.
Discover `plugins/observability-sentry/<package-version>/jini.plugin.json` beneath that root,
then use the existing preview/install/enable/configure flow and provider artifact loader.
The `./plugins/*` export exposes the same artifact files; no new loader is required.
The contribution remains `observability/sentry`, contract version 1.

The provider implements `@jini-ai/observability`. Hosts supply DSN and optional
environment configuration through the existing provider factory. This server-only plugin
has no browser consent adapter.

## What is sent

An error goes as its type, its code, its message and its source file positions. Message and stack are
masked first: keys, emails, phone numbers and home folders are hidden. A library that quotes something
a person typed inside its own error message still has that text sent. No prompt, reply or cost is
sent, attribute names are a fixed list, and the computer's name is not sent.

Native crash upload is off. Pass `nativeCrashUpload: true` in the factory options, with
`exportEnabled: true`, to get `port.crashUpload`, the address a desktop app uploads minidumps to. A
minidump holds process memory, so it can contain text a person typed, and nothing masks it.

Sources remain in `packages/provider-plugins/src/observability-sentry`.
Both `build` and `prepack` call the existing single-plugin builder, using this package's
version for the generated artifact. Build output under `plugins/` is generated and uncommitted.
Reviewed LICENSE and NOTICE files belong to this distribution; the builder retains them
and bundled dependency licenses inside the artifact before computing its integrity.


The host must pass `exportEnabled: true` in provider factory options to permit outbound
observability. Missing permission denies export while preserving local admission. Resolve the
boolean using `observabilityExportAllowed` from `@jini-ai/observability`; runtime
eligibility remains separate from configuration and consent. Rebuild this standalone artifact
when its provider implementation changes; installed bundles do not read workspace sources.

A host may bind `createSentrySourceMapAdapter` to upload selected source maps to an
existing release. Configure the project's regional HTTPS origin and supply a scoped
upload token through the host credential resolver. Client event DSNs do not authorize
release artifact uploads.
