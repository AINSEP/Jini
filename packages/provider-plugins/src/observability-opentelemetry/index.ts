/** `observability-opentelemetry`: setup only registers the factory; the SDK provider starts when a host initializes it. */
import {
  hasProviderAuthHeader,
  PluginProviderStartupError,
  type PluginSdk,
} from '@jini-ai/core/contracts/plugin-sdk';
import { readOpenTelemetryHost } from './configuration.js';
import { createOtelObservabilityAdapter, type OtelAdapterOptions } from './opentelemetry.js';
import { attributionOf } from '../attribution.js';
import manifest from './jini.plugin.json' with { type: 'json' };

// In the bundled module, which holds the SDK: the `./observability-opentelemetry/exporter` subpath is this file.
export { createOtlpExporter, type OtlpExporterDependencies } from './exporter.js';

const authHeaderNames = manifest.contributes.providers[0]!.settings.find(field => field.name === 'token')!.requiredUnless!.headerNames;

const text = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string`);
  return value;
};

/** One trimmed `Name=Value` pair as `[name, value]`, or null — what `/^([^=\s][^=]*?)\s*=\s*(.+)$/`
 *  captured: the name before the first `=` (trailing spaces dropped), and a non-empty value on
 *  one line. Parsed directly because that pattern backtracks super-linearly. */
function parseHeaderPair(pair: string): [string, string] | null {
  const eq = pair.indexOf('=');
  if (eq <= 0 || /\s/.test(pair[0]!)) return null;
  const value = pair.slice(eq + 1).trimStart();
  if (value === '' || /[\n\r\u2028\u2029]/.test(value)) return null;
  return [pair.slice(0, eq).trimEnd(), value];
}

/** The OTLP text form a settings card holds (`Name=Value,Name=Value`, as in the OTLP exporter spec). */
function headersFromText(value: string): Record<string, string> | undefined {
  if (!value.trim()) return undefined;
  const pairs = value.split(',').map((pair) => parseHeaderPair(pair.trim()));
  if (pairs.some((pair) => !pair)) throw new TypeError('headers must be Name=Value pairs separated by commas');
  return Object.fromEntries(pairs.map((pair) => [pair![0], pair![1].trim()]));
}

/** Generic OTLP headers (a collector's auth header), never a vendor-specific option: an object, or the card's text form. */
export function otlpHeadersOf({ value }: { value: unknown }, _optional: Record<string, never> = {}): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return headersFromText(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('headers must be an object of strings');
  const entries = Object.entries(value);
  if (entries.some(([, header]) => typeof header !== 'string')) throw new TypeError('headers must be an object of strings');
  return Object.fromEntries(entries) as Record<string, string>;
}

type OtlpCredentials = { auth?: string | undefined; username?: string | undefined; token?: string | undefined };

/** Validate explicit modes and build their header value without exposing credentials in errors.
 * Legacy callers without a mode, or with the former token mode, retain username/token inference.
 * @throws TypeError on missing explicit-mode credentials. @complexity O(c) credential text length.
 */
function otlpAuthorization({ auth, username, token }: OtlpCredentials, _optional = {}): string | undefined {
  if (auth === 'grafana-cloud' && !username?.trim()) throw new TypeError('Username / instance ID is required for Grafana Cloud');
  const value = token?.trim();
  if (!value) {
    if (auth) throw new TypeError('Token is required');
    return undefined;
  }
  if (!usesBasicAuthorization({ auth, username })) return `Bearer ${value}`;
  const credentials = `${username!.trim()}:${value}`;
  return `Basic ${Buffer.from(credentials).toString('base64')}`;
}

/** Explicit modes win; legacy callers infer Basic only from a saved username. O(u) username text. */
function usesBasicAuthorization({ auth, username }: OtlpCredentials, _optional = {}): boolean {
  return auth === 'grafana-cloud' || ((auth === undefined || auth === 'token') && Boolean(username?.trim()));
}

/** A legacy raw Authorization header remains usable after the saved auth choice is normalized.
 * Explicit tokens still replace raw auth; Grafana still requires its instance ID. O(b) header/credential text.
 */
function usesLegacyAuthorization({ auth, username, token, headers }: OtlpCredentials & { headers: Record<string, string> | undefined }, _optional = {}): boolean {
  if (token?.trim()) return false;
  if (auth === 'grafana-cloud' && !username?.trim()) return false;
  return Object.entries(headers ?? {}).some(([name, value]) => hasProviderAuthHeader({ text: `${name}=${value}`, names: authHeaderNames }));
}

/**
 * Grafana Cloud uses Basic base64(instance:token); token-only uses Bearer; none removes auth.
 * Built here so nobody hand-encodes base64. It replaces any Authorization in the extra headers;
 * callers without an explicit mode or token keep older raw-header settings unchanged.
 * Explicit authenticated modes fail before exporter construction if their credentials are absent.
 * @throws TypeError with fixed text, never credential values. @complexity O(h) extra headers.
 */
export function otlpAuthHeaders({ auth, username, token, headers }: { auth?: string | undefined; username?: string | undefined; token?: string | undefined; headers?: Record<string, string> | undefined }, _optional: Record<string, never> = {}): Record<string, string> | undefined {
  if (auth === 'none') return headers && Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'authorization'));
  if (usesLegacyAuthorization({ auth, username, token, headers })) return headers;
  const authorization = otlpAuthorization({ auth, username, token });
  if (!authorization) return headers;
  const extra = Object.entries(headers ?? {}).filter(([name]) => name.toLowerCase() !== 'authorization');
  return { ...Object.fromEntries(extra), Authorization: authorization };
}

/** Only explicit, fixed plugin guidance leaves this boundary; SDK errors remain private causes. */
function startOpenTelemetryAdapter(required: Parameters<typeof createOtelObservabilityAdapter>[0], optional: OtelAdapterOptions = {}) {
  try { return createOtelObservabilityAdapter(required, optional); }
  catch (cause) {
    throw new PluginProviderStartupError({ reason: 'The OpenTelemetry exporter could not initialize.',
      action: 'Check the OTLP endpoint and authentication settings, then save again.', cause });
  }
}

/**
 * Builds the configured adapter. Hosts select this plugin only when an endpoint is configured.
 * @param required `{ serviceName, tracerName?, endpoint?, tracesEndpoint?, auth?, username?, token?, headers? }`; credentials are
 *   `token` (+ `username`; see {@link otlpAuthHeaders}) and/or `headers` (object or the card's `Name=Value,…` text). `tracerName` defaults to `serviceName`. `attribution.attributes`
 *   (host-named, e.g. which site) go on every span's resource.
 * @param optional `{ context, scope, exportEnabled?, aiFields?, includeExceptionText?, spanProcessors?, metricReaders? }`: `aiFields`
 *   (`{ model, toolNames, tokens }`, each false when absent) says what may be sent about AI work; `context` is diagnostics' helpers as the
 *   domain's provider contract registers them, `scope` the host's active-span scope; explicit host permission
 *   (defaults false) and SDK test seams. Denied instances keep local tracing without exporters.
 *   Set `includeExceptionText: false` to retain only structured exception attributes.
 * @returns `{ port, dispose }`. @throws OpenTelemetryProviderConfigError at initialize when `context` or `scope` is incomplete;
 *   TypeError on missing endpoint or malformed input.
 */
export function createOpenTelemetryProvider(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}) {
  const endpoint = text(required.endpoint, 'endpoint');
  const tracesEndpoint = text(required.tracesEndpoint, 'tracesEndpoint');
  const serviceName = text(required.serviceName, 'serviceName');
  const { context, scope } = readOpenTelemetryHost({ context: optional.context, scope: optional.scope });
  const config = context.resolveObservabilityConfig({
    serviceName: serviceName ?? '', tracerName: text(required.tracerName, 'tracerName') ?? serviceName ?? '',
  }, { ...(endpoint === undefined ? {} : { endpoint }), ...(tracesEndpoint === undefined ? {} : { tracesEndpoint }) });
  if (!config.enabled) throw new TypeError('an OTLP endpoint is required');
  const headers = otlpAuthHeaders({ auth: text(required.auth, 'auth'), username: text(required.username, 'username'), token: text(required.token, 'token'), headers: otlpHeadersOf({ value: required.headers }) });
  const spanProcessors = optional.spanProcessors as OtelAdapterOptions['spanProcessors'];
  const metricReaders = optional.metricReaders as OtelAdapterOptions['metricReaders'];
  // General endpoint is the shared collector base; signal overrides select only their own route.
  const resourceAttributes = attributionOf({ value: required.attribution }).attributes;
  const options: OtelAdapterOptions = { exportEnabled: optional.exportEnabled === true, endpoint, metricReaders, ...(headers ? { headers } : {}), ...(spanProcessors ? { spanProcessors } : {}), resourceAttributes,
    signal: optional.signal as AbortSignal | undefined,
    reportTelemetry: optional.reportTelemetry as OtelAdapterOptions['reportTelemetry'], info: optional.info as OtelAdapterOptions['info'],
    aiFields: optional.aiFields as OtelAdapterOptions['aiFields'],
    includeExceptionText: optional.includeExceptionText as OtelAdapterOptions['includeExceptionText'] };
  const { port, dispose } = startOpenTelemetryAdapter({ config, context, scope }, options);
  return { port, dispose: (_required: Record<string, never>, _optional: Record<string, never> = {}) => dispose() };
}

export default {
  definition: {
    setup(sdk: PluginSdk): void {
      sdk.providers.register({ contract: 'observability', id: 'opentelemetry', contractVersion: 1, factory: createOpenTelemetryProvider });
    },
  },
};

export { createPrometheusAlertAdapter, createPrometheusUptimeAdapter, type PrometheusAlertRule, type PrometheusUptimeScrape } from './prometheus-monitoring.js';
