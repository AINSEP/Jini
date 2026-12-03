/** `ai-trace-langfuse`: setup only registers the factory; the Langfuse client is built when a host initializes it. */
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createProviderTelemetryReporter, type ProviderTelemetryOptions } from '../telemetry-reporter.js';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { createLangfuseAiTraceSink, createLangfuseClient, type LangfuseClientPort } from './langfuse.js';
import { attributionOf } from '../attribution.js';

function textOf(value: unknown, name: string, { required }: { required: boolean }): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a non-empty string`);
  return value.trim();
}

/**
 * Builds the configured sink. Hosts wrap it in the agent-runtime fan-out with any local sink.
 * @param required `{ publicKey, secretKey, baseUrl?, environment?, release? }` from secure plugin settings.
 * @param optional `{ client? }`: a borrowed client (tests: a recording one, never a live call); never closed here.
 * @returns `{ port: AiTraceSink, dispose }`; dispose shuts down a factory-built client, and only flushes a borrowed one.
 * @throws TypeError on missing keys or malformed optional strings.
 */
interface LangfuseResource {
  readonly port: AiTraceSink;
  dispose(required: Record<string, never>, optional?: Record<string, never>): Promise<void>;
}

export function createLangfuseProvider(required: Readonly<Record<string, unknown>>, optional: Readonly<Record<string, unknown>> = {}): LangfuseResource {
  const config = { publicKey: textOf(required.publicKey, 'publicKey', { required: true })!, secretKey: textOf(required.secretKey, 'secretKey', { required: true })! };
  const extras = Object.fromEntries((['baseUrl', 'environment', 'release'] as const)
    .map((name) => [name, textOf(required[name], name, { required: false })] as const).filter(([, value]) => value !== undefined));
  const borrowed = optional.client as LangfuseClientPort | undefined;
  const client = borrowed ? borrowed : createLangfuseClient({ ...config, ...extras }, { signal: optional.signal as AbortSignal | undefined });
  // A host-supplied client may serve other consumers, so retirement only flushes it.
  const close = (_required: Record<string, never>, _optional: Record<string, never> = {}) => borrowed ? client.flushAsync() : client.shutdownAsync();
  const telemetry = optional as ProviderTelemetryOptions;
  // A configured provider diagnostic owns SDK faults. Without one, the sink's caller still owns them.
  const delivery = typeof telemetry.reportTelemetry === 'function' ? createProviderTelemetryReporter({
    endpoint: extras.baseUrl ?? 'https://sdk-default',
    describeTelemetryFailure: ({ error }) => ({ errorClass: error as string }),
  }, telemetry) : undefined;
  const port = createLangfuseAiTraceSink({ client, attribution: attributionOf({ value: required.attribution }) }, {
    close, closeStep: borrowed ? 'flush' : 'shutdown',
    ...(delivery ? { onFailure: ({ phase, step }) => delivery.result({ phase, outcome: 'failed', error: step }) } : {}),
  });
  return { port, dispose: async () => { await port.shutdown?.(); } };
}

export default {
  definition: {
    setup(sdk: PluginSdk): void {
      sdk.providers.register({ contract: 'ai_trace', id: 'langfuse', contractVersion: 1, factory: createLangfuseProvider });
    },
  },
};
