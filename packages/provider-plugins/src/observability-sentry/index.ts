/** `observability-sentry`: setup only registers the factory; the private client is built when a host initializes it. */
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { attributionOf } from '../attribution.js';
import { readSentryContext } from './configuration.js';
import { createSentryObservabilityAdapter, type SentryAdapterOptions } from './sentry.js';

/** Optional release input is validated before client construction. O(1), no effects. */
function releaseInput({ release }: Readonly<Record<string, unknown>>, _options = {}): { release?: string } {
  if (release === undefined) return {};
  if (typeof release !== 'string') throw new TypeError('release must be a string');
  return { release };
}

/**
 * Builds the configured adapter. Hosts select this plugin only when a DSN is configured.
 * The rate defaults to 0: errors only.
 *   The host's attribution attributes become tags on every event and transaction; a blank
 *   `environment` defaults to its `deployment.environment`.
 * @param optional `{ context, exportEnabled?, aiFields?, nativeCrashUpload?, client?, transport? }`: `context` is diagnostics'
 *   helpers as the domain's provider contract registers them; explicit host export permission (defaults
 *   false), the AI names allowed, native crash upload (off unless `true`; a dump holds process memory
 *   and can contain typed text), a host-owned client to reuse, or a test transport. Permission never
 *   grants consent.
 * @returns `{ port, dispose }`. @throws SentryProviderConfigError at initialize when `context` is incomplete; TypeError on invalid card fields or a malformed attribution.
 */
export function createSentryProvider(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}) {
  const { dsn, environment = '', tracesSampleRate = 0 } = required;
  if (typeof dsn !== 'string' || !dsn.trim()) throw new TypeError('dsn must be a non-empty string');
  if (typeof environment !== 'string') throw new TypeError('environment must be a string');
  const sampleRate = validatedSampleRate({ tracesSampleRate });
  const tags = attributionOf({ value: required.attribution }).attributes;
  const resolvedEnvironment = environment || tags['deployment.environment'];
  const config = { enabled: true as const, dsn: dsn.trim(), tracesSampleRate: sampleRate, tags, ...releaseInput(required), ...(resolvedEnvironment ? { environment: resolvedEnvironment } : {}) };
  const { port, dispose } = createSentryObservabilityAdapter({ config, context: readSentryContext({ context: optional.context }) }, optional as SentryAdapterOptions);
  return { port, dispose: (_required: Record<string, never>, _optional: Record<string, never> = {}) => dispose() };
}

function validatedSampleRate({ tracesSampleRate }: { tracesSampleRate: unknown }, _options = {}): number {
  if (typeof tracesSampleRate !== 'number' || !(tracesSampleRate >= 0 && tracesSampleRate <= 1)) throw new TypeError('tracesSampleRate must be within 0..1');
  return tracesSampleRate;
}

export default {
  definition: {
    setup(sdk: PluginSdk): void {
      sdk.providers.register({ contract: 'observability', id: 'sentry', contractVersion: 1, factory: createSentryProvider });
    },
  },
};

export { createSentrySourceMapAdapter } from './source-map.js';
