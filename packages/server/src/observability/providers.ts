import { recordFallback } from '@jini-ai/core/contracts/observability-module';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { fanOutProductAnalytics, createNoopProductAnalytics, withProductAnalyticsGuards } from '@jini-ai/analytics/product';
import { noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort, type LocalTraceOpener, type ObservabilityPort, type ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';
import { describeTelemetryFailure, observabilityProviderContract } from '@jini-ai/observability';
import { createAsyncLocalSpanScope, createTracker, observabilityNodeProviderContext } from '@jini-ai/observability/node';
import type { PluginProviderHost, PluginProviderLease } from '@jini-ai/plugins/host';
import { createDefaultLocalObservability, type DefaultLocalObservabilityOptions } from './default.js';

function requireMethods(methods: readonly string[], description: string) {
  return ({ provider }: { provider: unknown }) =>
    typeof provider === 'object' && provider !== null && methods.every(method => typeof Reflect.get(provider, method) === 'function')
      ? undefined : description;
}

/** Register with the existing plugin host alongside its other contracts. */
export const defaultObservabilityProviderContracts = [
  { ...observabilityProviderContract, context: { ...observabilityProviderContract.context, ...observabilityNodeProviderContext } },
  { contract: 'ai_trace', validate: requireMethods(['record'], 'Expected an AI trace sink with a record method.') },
  { contract: 'product_analytics', validate: requireMethods(['capture', 'identify'], 'Expected a product analytics port with capture and identify methods.') },
] as const;

interface ProviderSelection {
  input: Readonly<Record<string, unknown>>;
  factoryOptions?: Readonly<Record<string, unknown>>;
}
interface ObservabilityProviderSelections {
  opentelemetry?: ProviderSelection;
  sentry?: ProviderSelection;
  langfuse?: ProviderSelection;
  posthog?: ProviderSelection & {
    consent: Parameters<typeof withProductAnalyticsGuards>[0]['consent'];
    consentRevision?: NonNullable<Parameters<typeof withProductAnalyticsGuards>[1]>['consentRevision'];
  };
}

async function initialize(
  { host, contract, id, selection, failures }: { failures: Map<string, unknown>; host: PluginProviderHost; contract: string; id: string; selection: ProviderSelection | undefined },
  defaults: Readonly<Record<string, unknown>> = {},
): Promise<PluginProviderLease | undefined> {
  // The host selects installed providers. Empty selection means local diagnostics only.
  if (!selection) return;
  let detail = 'No active provider was found.';
  try {
    const lease = await host.initialize({ contract, id, input: selection.input }, { factoryOptions: { ...defaults, ...selection.factoryOptions } });
    // The plugin host may retire a contribution while its factory is initializing.
    if (lease) return lease;
  } catch (error) {
    failures.set(id, error);
    // Provider inputs and exception text can contain credentials.
    // Report only the approved error class and numeric status.
    const { errorClass = 'Error', statusCode } = describeTelemetryFailure({ error });
    detail = statusCode === undefined ? errorClass : errorClass + ' (HTTP ' + statusCode + ')';
  }
  try { createConsoleLogger({ prefix: '' }).warn({ message: `OBSERVABILITY_PROVIDER_UNAVAILABLE: Could not initialize ${contract}/${id}. ${detail} Check the provider installation and settings.` }); }
  catch { /* Logging must not break startup. */ }
  return undefined;
}

function activePort<T extends object>(lease: PluginProviderLease, fallback: T): T {
  return new Proxy(fallback, {
    // Callers supply mutable copies of the noop ports as proxy targets.
    get(_target, key) {
      const active = () => lease.isCurrent({}) ? lease.port as T : fallback;
      const port = active();
      const value: unknown = Reflect.get(port, key);
      // Resolve the active generation again when a borrowed method is eventually invoked.
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const current = active();
        const method: unknown = Reflect.get(current, key);
        return typeof method === 'function' ? Reflect.apply(method, current, args) : undefined;
      };
    },
  });
}

function guardedAnalytics(lease: PluginProviderLease | undefined, selection: ObservabilityProviderSelections['posthog']): ProductAnalyticsPort | undefined {
  // Consent is required for analytics, separate from diagnostic recording.
  if (!lease || !selection) return;
  const inner = activePort(lease, { ...createNoopProductAnalytics({}) });
  const { consent, consentRevision } = selection;
  return withProductAnalyticsGuards({ inner, consent }, consentRevision === undefined ? {} : { consentRevision });
}

function combineProductAnalytics(local: ProductAnalyticsPort | undefined, remote: ProductAnalyticsPort | undefined): ProductAnalyticsPort | undefined {
  // Keep existing single-provider behavior, including its identity and browser contribution.
  if (local === undefined || remote === undefined) return local ?? remote;
  return fanOutProductAnalytics({ ports: [local, remote] });
}

/** Bind selected plugin leases and the default local trace at host startup. */
export async function bindDefaultObservabilityProviders(
  { appName, dataDir, host, openLocalTrace }: { appName: string; dataDir: string; host: PluginProviderHost; openLocalTrace: LocalTraceOpener },
  selections: ObservabilityProviderSelections = {},
  options: DefaultLocalObservabilityOptions = {},
) {
  const failures = new Map<string, unknown>();
  const [otel, sentry, langfuse, posthog] = await Promise.all([
    initialize({ host, failures, contract: 'observability', id: 'opentelemetry', selection: selections.opentelemetry }, { scope: createAsyncLocalSpanScope({}) }),
    initialize({ host, failures, contract: 'observability', id: 'sentry', selection: selections.sentry }),
    initialize({ host, failures, contract: 'ai_trace', id: 'langfuse', selection: selections.langfuse }),
    initialize({ host, failures, contract: 'product_analytics', id: 'posthog', selection: selections.posthog }, { describeTelemetryFailure }),
  ]);
  const extraSinks = [otel, sentry].flatMap(lease => lease ? [activePort<ObservabilityPort>(lease, { ...createNoopObservabilityPort({}) })] : []);
  const aiTraceSinks = langfuse ? [activePort<AiTraceSink>(langfuse, { ...noopAiTraceSink })] : [];
  const local = createDefaultLocalObservability({ appName, dataDir, openLocalTrace }, {
    ...options, extraSinks: [...extraSinks, ...(options.extraSinks ?? [])], aiTraceSinks: [...aiTraceSinks, ...(options.aiTraceSinks ?? [])],
  });
  for (const [wanted, error] of failures) {
    recordFallback({ port: local.observability, wanted, used: 'remaining-sinks', reasonCode: 'PROVIDER_UNAVAILABLE', error });
  }
  const remoteAnalytics = guardedAnalytics(posthog, selections.posthog);
  const productAnalytics = combineProductAnalytics(local.productAnalytics, remoteAnalytics);
  let closing: Promise<void> | undefined;
  return {
    ...local,
    productAnalytics,
    tracker: createTracker({ observability: local.observability, ...(productAnalytics === undefined ? {} : { productAnalytics }) }),
    close: () => closing ??= local.close().finally(async () => {
      await Promise.all([otel, sentry, langfuse, posthog].map(lease => lease?.dispose({})));
    }),
  };
}
