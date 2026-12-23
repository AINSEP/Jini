---
name: "jini-observability-boundaries"
description: "Wire observability and error boundaries in Jini hosts. Use when choosing telemetry adapters, reporting unexpected failures, adding an error ID, or checking that instrumentation excludes user content."
---

# Observability and error boundaries on Jini

Use Jini's public package entry points. These are package names and subpaths, not paths to private host code.

| Package | Public subpaths | Use |
| --- | --- | --- |
| `core` | `contracts/observability` | Inject `ObservabilityPort` and, separately, `ProductAnalyticsPort`. Use `createNoopObservabilityPort` unless the host explicitly enables an adapter. Keep analytics disabled by default too. |
| `core` | `errors/reporter`, `errors/error-id`, `errors/sentences` | Compose one reporter per process. At an outward-facing boundary, translate an unexpected failure to a safe user message and incident ID. |
| `observability` | the package root | Use the public tracker helpers and export eligibility policy. An exporter failure must not fail the original operation. |
| `provider-plugins` | `observability-sentry`, `observability-opentelemetry`, `analytics-posthog` | Choose optional host adapters for error tracking, tracing and metrics, or product analytics respectively. Configure them at composition, never in feature code. |

## Place one reporting boundary

Keep feature code on neutral ports. Let it propagate an unexpected failure to the owning HTTP route, tool executor, job, or UI/IPC boundary. If you need to attach context, keep it typed and preserve the cause. Don't report in an inner catch and then report the same failure again at the edge. A retry that succeeds, an expected refusal, and a cancellation are not incidents. When two boundaries must handle the same exception, use the shared reporter and preserve the same exception object so it can reuse the incident ID.

Return a plain, operation-specific sentence and the error ID for an unexpected failure, for example, “The save didn’t finish. Error ID ERR-…”. Give the user a useful next step when there is one. Do not return a stack, raw provider response, filesystem path, or input fragment. Keep typed refusal codes distinct from incident IDs.

## Keep text out of telemetry

Decide what is allowed before constructing any event. Prefer fixed operation and route names, status categories, durations, counts, and generated correlation IDs. Never send user text in errors, logs exported as telemetry, spans, breadcrumbs, crash attachments, or analytics. This includes prompts, replies, filenames or URLs supplied by the user, document or form content, and values embedded in exception messages or causes. Omit AI analytics input and output even when a provider accepts them. Pass a fixed safe error type/message to the export adapter rather than handing it a raw error with user text in it. Secret scrubbing is a backstop, not permission to export arbitrary text.

Verify at the provider boundary with a fake sink. Check that a sentinel embedded in input, exception message, and nested cause is absent from the complete captured payload. Check that a success, refusal, and cancellation produce no incident, one unexpected failure produces one record with the same ID shown to the user, the default configuration makes no outbound telemetry call, and a failing exporter leaves the original result unchanged.
