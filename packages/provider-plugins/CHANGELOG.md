## 0.7.50

- Allow chart columns to declare date, currency, percent, or plain number meanings and how missing data is drawn. These meanings format axes, tooltips, and table values consistently.

- Percent series declared on different scales now share one plot scale in the ECharts and Recharts providers, so 0.5 and 50 are both drawn as 50%. New `chartPlotSpec` does the rescaling.

## 0.7.49

- Format fractional chart values as percentages on axes, labels, and tooltips with an optional percent style.

## 0.7.48

- - `openAppTrace({ appName, dataDir, development })` opens a host's own SQLite trace file: on in
    development, off otherwise unless `enabled`, `metadata` capture outside development, database
    queries over 50 ms recorded one by one. It never throws.
  - Request spans carry `db.query_count` and `db.query_time_ms`.
  - `openDefaultLocalTrace` accepts `recordDbQueries`.
  - The SQLite kernel treats the disabled observability port as none, so it adds no timing work.

- Chart specs take `format.precision` (and `axes.*.format.precision`), the most fraction digits a chart label shows. With `notation` set too, a donut's centre total reads like its legend and tooltip. The data table still shows exact values.

- Charts (Recharts and ECharts) have fourteen series colors instead of six. The first six are unchanged. New host tokens `--jini-chart-7` to `--jini-chart-14` have light and dark defaults. From the fifteenth series the colors repeat with a second cue: a dash pattern, plus a marker shape on lines and points. A host that overrides only `--jini-chart-1` to `-6` gets Jini's defaults for the new slots.

- Browser timings are now stored with the duration the page measured, not about 0 ms. Adds an optional `ObservabilityPort.recordFinished`, percentile and slowest-span reports over the SQLite trace file (`readTraceTimings`, `readSlowestTraces`, `trace-run.mjs --timings`), and two read-only assistant tools. `openDefaultLocalTrace` accepts `capture`. SQLite trace provider retention now trims the oldest rows of the whole file, not only those of its own app, scenario and commit, so an older commit can no longer force out the newest rows.

- Request spans join the trace named by a valid incoming `traceparent` header, and all-zero ids are rejected. `RequestTrackingOptions` takes an optional `traceparent`, and `traceIdsFromTraceparent` reads one. An incoming request is recorded even when its header says the caller did not sample it. The OpenTelemetry port now implements `recordFinished`, so finished work keeps its own start and end times and its named parent; its span ports take an optional `startTime` and `endTime`.

- Keep SQLite tracing available when the optional background lookup index fails to build.

- The Recharts provider now draws a `null` cell on a bar or line chart as a gap instead of refusing the whole chart. Pie charts still need a number in every row. A refused cell's row and column are named in the `UnsupportedChartSpecError` message, which now carries the code `UNSUPPORTED_CHART_SPEC`.

- Timing reports, the slowest-span list and their examples now read the last 24 hours unless `since` is given (`since: 0` reads everything), use an index on span start times, and a report ranks at most the newest 200,000 rows, setting `truncated` when it left some out.

- `openAppTrace` now keeps 60 days and 250 MiB of trace history by default, so timings can be compared across builds. `openDefaultLocalTrace` keeps seven days and 50 MiB.

- The local trace can be emptied: `openAppTrace(...).clear({ before? })` removes all rows, or those from before a time, and returns the disk space while the app keeps writing. New assistant tool `observability_clear_trace`, which asks for approval before it runs; pass `clearTrace` to enable it.

- Build the span trace lookup index off the host thread when upgrading a populated trace file with a bundled SQLite opener.

- New `readTraceLaunches` reader (and `readLaunches` on the timings reader) lists process starts and which ones ended unexpectedly. The timing, slowest-trace and example reads accept `appVersion` and `arch` filters.

- `openAppTrace` records one row per process start in its trace file (application version, OS, architecture, processor and computer model, memory, Node and Electron versions, start and clean stop), and each row written afterwards carries that launch's id. No computer name, user name, serial number or path is stored. New options: `appVersion`, and `windowsRoot` for a computer where Windows is not in `C:\Windows` (used to read the computer model).

- A trace that is off now marks its timing and launch reports `recording: false`, so a screen or tool can say recording is off instead of showing the empty report as if nothing were slow.

- Let both SQLite trace provider factories record and share one launch per process and trace file.

- `openAppTrace` and `openDefaultLocalTrace` return `timings`, a reader that uses the writer's own SQLite library. `TraceTimingSource` accepts `open` so other hosts can do the same. Reading a trace with `node:sqlite` in a process that writes it with `better-sqlite3` could drop the writer's file locks: use `trace.timings` there instead of `createTraceTimingsReader({ path })`.

- `readTraceSpans({ path }, { traceId, limit })` returns the spans of one trace, oldest first, as `{ spans, truncated }`, for a drill-down from a timing report. Readers from `createTraceTimingsReader` have it as `readTraceSpans`; it is optional on `TraceTimingsReader`. It applies no time window.

## 0.7.47

- Stop charts from cutting off the first digit of value axis numbers.

- The SQLite trace observability provider takes `recordDbQueries`: `failed`, or a number of milliseconds to record failed queries and slower ones. Other database queries are never written. The default records all of them.

- SQLite traces with `capture` set to `metadata` or `off` no longer hold error messages. A reported error keeps its type, code, ids and code locations, including those of its causes. To keep redacted messages as before, set the new `errorText` setting to `redacted`. `full` capture is unchanged.

- Fix SQLite trace retention freezing the process once the trace file passed its size limit. Old rows are now found through new time indexes (added to existing trace files the first time they are opened), outside the write transaction, in short passes that back off, so other processes sharing the file are no longer locked out for seconds at a time.

## 0.7.44

- `openDefaultLocalTrace` accepts `retention: false` (keep every record) and an `onFailure` callback; the README now says bundled apps must declare `better-sqlite3`.

- `openDefaultLocalTrace` accepts `scenario` and `commit` tags (also on `LocalTraceOpenOptions`).

- Route diagnostics through the shared logger so the log-safety ratchet passes. The `routine-wake-reconcile-failed` log entry now reports the error's class and code instead of its message; the `onError` callback still receives the original error.

- Report whether SQLite trace errors were admitted to the local write queue so callers can issue accurate receipts.

## 0.7.29

- Rebundle the @jini-ai/core 0.7.29 licence metadata in each provider plugin. No plugin code changes.

## 0.7.28

- Rebundle the @jini-ai/core 0.7.28 licence metadata in each provider plugin. No plugin code changes.

## 0.7.27

- Rebundle the @jini-ai/core 0.7.27 licence metadata in each provider plugin. No plugin code changes.

## 0.7.26

- Rebundle the @jini-ai/core 0.7.26 licence metadata in each provider plugin. No plugin code changes.

## 0.7.24

- Rebundles @jini-ai/core 0.7.24 licence metadata in each provider plugin; no plugin code changes.

## 0.7.23

- Rebundles @jini-ai/core 0.7.23 licence metadata in each provider plugin; no plugin code changes.

## 0.7.22

- Rebundles @jini-ai/core 0.7.22 licence metadata in each provider plugin; no plugin code changes.

## 0.7.20

- Recharts provider: draw multi-series bar and line charts, axis titles and number formats, size axes to their labels and keep the legend inside the card.

## 0.7.19

- Refresh provider bundles and keep the SQLite trace adapter aligned with core.

## 0.7.18

- Ships the SQLite trace provider documentation in the sealed distribution alongside the matching core and protocol peers.

## 0.7.17

- Re-bundles core 0.7.17 into the observability-opentelemetry, observability-sentry, observability-sqlite-trace and xai plugins. No API change; peers stay `^0.7.16`.

## 0.7.16

- Adds `@jini-ai/provider-plugins/observability-sqlite-trace`: a SQLite trace plugin with a host-supplied open factory, a timeline reader and the `trace-run` CLI.
- Re-bundles core and protocol 0.7.16; peers `^0.7.16`.

## 0.7.15

- Re-bundles core and protocol 0.7.15; peers `^0.7.15`.

## 0.7.14

- Rebuilt against @jini-ai/core 0.7.14 (bundled).

## 0.7.13

- Rebuilt against @jini-ai/core 0.7.13 (bundled).

## 0.7.6

### Changes

- Improve telemetry exporter failure isolation and safe reporting across provider adapters.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, Tovu→Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Publish stable versioned provider paths and catalog metadata with matching core and protocol peer ranges.
- Expose typed OpenTelemetry factory ports and accept injected commerce helpers in the Stripe provider.

## 0.7.2

## 0.7.1

## 0.7.0

## 0.6.23

- Security hardening.

# @jini-ai/provider-plugins

## 0.6.22

- Rebuilt with core, diagnostics, plugins and ui 0.6.22: the Sentry and OpenTelemetry server bundles carry the current redaction, and bundled license records are current.

## 0.6.19

- ECharts pie and donut specs now draw every series as an equally wide concentric ring, preserving the donut hole, category palette, shared legend and series/category/value tooltips. Single-series options are unchanged; missing/null shares, negative shares and all-zero rings retain the core table fallback.
- Publishable again, for the providers with no package of their own: the browser chart providers. Exports `./charts-recharts/*` and `./charts-echarts/*` (each its own `plugins/<id>/` folder), `./package.json`, `./catalog` and `./plugins/*`; `files` lists only the two chart payloads. `build`/`prepack` type-check, then build both charts. Removed: the `./build` export (workspace tooling; pack tests import the builder from source). Recharts, React, ECharts, zrender and tslib are bundled into the artifacts and stay development dependencies. `catalog.json` lists only the two chart artifacts.
- The builder swaps only `plugins/<id>`, so building a second id into the same package keeps the first.
- The builder bundles each manifest-declared `browserProviders` script and stylesheet from the same `client/` path under the source (`.ts`/`.tsx` for scripts) for the browser (ESM, es2022, minified, `NODE_ENV=production`), refuses any remaining import (no Node-builtin allowance), retains bundled licenses, covers the assets in the integrity map and validates the declarations before staged publication.
- New browser-only provider source `charts-recharts` (`tovu/charts-recharts`, browser provider `plugin.recharts`, kinds bar, line and pie), restored from the deleted `@jini-ai/charts-recharts` workspace with Recharts 3.10.1 and React 19.2.7 pinned exactly. It carries the three fixes that were hand-patched into the first host's shipped bundle: bar labels get their band less 4px and three lines on a 58px axis, so dock-width labels stop truncating; bar and line charts of whole counts get whole-number y ticks, `min(5, max(2, span + 1))` of them with the span measured from zero, so a largest count of 1 draws 0–1; fractional data keeps Recharts' defaults. Its server entry registers nothing. JSX is type-checked only through `tsconfig.charts.json`, and only `src/charts-*` tests run in jsdom.
- Recharts bar labels keep each " · " separator on the line of the word before it (a no-break space), so a narrow band never draws the dot alone on a line (the first host's 47b4199e0 patched the same symptom into its shipped bundle by binding the dot forward, which re-truncates the next word at ~300px).
- The artifact integration test covers browser-only sources. For each one it checks the packed declaration, `validateBrowserProviders`, client assets with no imports, a server entry that registers nothing, install and load with no server provider, host admission of the retained bytes, and a mount of the built bundle.
- New browser-only provider source `charts-echarts` (`jini/charts-echarts`, browser provider `plugin.echarts`, kinds bar, line, area, pie, donut, scatter and stacked-bar) on Apache ECharts 6.1.0, pinned exactly. It draws multi-series specs, axis names and `format`/axis number formats; scatter reads `categoryKey` as the numeric x and each series as a y; whole-number data gets whole ticks. It registers only the charts and components those kinds use, always renders SVG (never canvas) with ECharts' aria description on, paints with the host's `--jini-chart-*` tokens (palette defaults in its own stylesheet), and replaces series and axes on every update so a dropped series or a former kind leaves nothing behind. `supportsEChartsSpec` refuses what it would draw incompletely (unknown kinds, text or nested values, all-gap data, mismatched or negative or all-zero pie shares, non-numeric scatter x, malformed locales), so the host falls back to the next provider or the table. Its server entry registers nothing. The artifact integration test packs, admits and mounts its built bundle.

## 0.6.17

### Patch Changes

- Handle npm 12 pack JSON through the shared parser in artifact tests; align release-version fixtures with 0.6.17.

## 0.6.13

### Patch Changes

- e46b6ec: The Langfuse AI-trace sink moved out of `@jini-ai/agent-runtime` into the `ai-trace-langfuse` provider plugin (contract `ai_trace`), which bundles the `langfuse` SDK. Removed: the `@jini-ai/agent-runtime/ai-trace/langfuse` subpath (`createLangfuseAiTraceSink`, `loadLangfuseAiTraceSink`, `toLangfuseCall`). The runtime core has no Langfuse reference; a core-wide boundary test refuses vendor SDK imports or dependencies in any other package.
- 63bacc5: OpenTelemetry and Sentry observability adapters moved out of `@jini-ai/diagnostics` into the `observability-opentelemetry` and `observability-sentry` provider plugins of `@jini-ai/provider-plugins`. Removed: the `@jini-ai/diagnostics/observability/opentelemetry` and `/observability/sentry` subpaths and every `@opentelemetry/*` / `@sentry/node` dev and optional peer dependency. The OTel plugin accepts any OTLP/HTTP endpoint plus generic request headers. Packages bundled into plugin artifacts now ship their LICENSE file.
- 212cf50: The PostHog product-analytics adapter moved out of `@jini-ai/analytics` into the `analytics-posthog` provider plugin (contract `product_analytics`). Removed: the `@jini-ai/analytics/product/posthog` subpath and the optional `posthog-node` peer. `@jini-ai/analytics/product` is verified to bundle for a browser target with no Node builtin.
- 31819c8: The Stripe `PaymentsProvider` adapter moved unchanged out of `@jini-ai/capability-providers` into the `payments-stripe` provider plugin (move only: commerce's payment contract is canonical, conversion is deferred, and no host selects or activates it). Removed: the `@jini-ai/capability-providers/adapters/stripe` subpath. The hardwiring check treats `provider-plugins/` sources as provider adapters.
- 63342e9: The PostHog, Sentry, OpenTelemetry and Langfuse provider plugins show short display names ("PostHog", "Sentry", "OpenTelemetry", "Langfuse") instead of "<vendor> <category> provider".
- 4a9d6ca: Provider factories accept a neutral host `attribution` input (`attributes`, `groups`, `tags`; the host names the keys): OTel adds the attributes to every span's resource (`service.name` stays the host's), PostHog adds them to every event's properties (not overridable by the event) plus `$groups`, Langfuse adds them to trace metadata and appends the tags.
- 1f2464f: Add admitted server-provider factory contributions and generation-scoped resource disposal to the
  existing plugin host. Introduce one self-contained provider artifact distribution with a tiny
  fixture, integrity maps, bundled license texts, and build-on-pack support.
  Pending initialization settles on retirement or a configurable `initializeTimeoutMs`, so a
  hung factory cannot block boot or shutdown; shutdown also awaits in-flight direct lease disposal.
- 146be48: `ai-trace-langfuse`: a host-supplied (borrowed) client is never shut down by the provider; dispose and the sink's `shutdown` only flush it. A factory-built client is still shut down on dispose.
- 839dba9: `observability-opentelemetry`: the OTLP exporter, sampler, span limits and batch settings come from injected configuration only; standard `OTEL_*` environment variables (headers, endpoint, compression, sampler, resource attributes) no longer change what the plugin exports or where.
- 223fc22: Provider declarations may declare `settings` (public and secret fields, `name` = factory input key) so a host can render its secure settings card and decide "configured?" without executing plugin code. The OTel, Sentry, PostHog and Langfuse provider plugins declare theirs; the OTel factory also accepts the OTLP `Name=Value,…` header text and defaults `tracerName` to `serviceName`.
- 106d9dd: Provider settings fields can declare a `default`, `options` (a select of `{ value, label }`) and `allowCustom` (free text beside the options); public fields only. PostHog and Langfuse declare their cloud regions (PostHog US by default, Langfuse EU); OpenTelemetry takes a username/instance ID + token and builds `Authorization: Basic` (or `Bearer` with no username) itself, keeping raw extra headers as an advanced field (a card saved with raw headers still applies).

Release notes are maintained by Changesets.
