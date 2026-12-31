import type { AiTraceSink } from './ai-trace/types.js';
import type {
  FailureRecordingSettings, LocalTraceOpenOptions, ObservabilityAdapter, ObservabilityPort, ProductAnalyticsPort,
} from './observability-module/ports.js';
import type { ObservabilityReader } from './observability-module/store.js';

// The opener composes the reader and the ports. The reader itself only needs the ports.
export * from './observability-module/ports.js';

export type LocalTraceOpener = ((
 required: { appName: string; dataDir: string },
 options?: LocalTraceOpenOptions,
) => { observability: ObservabilityPort; aiTraceSink: AiTraceSink; productAnalytics?: ProductAnalyticsPort; close(): Promise<void> } | undefined) & {
 /** Optional companion supplied by providers with a separate local failure store. */
 openFailureRecord?(required: { appName: string; dataDir: string }, options?: {
   exactSecrets?: readonly string[] | undefined; homeDir?: string | undefined; appRoot?: string | undefined;
   onFailure?: (failure: { error: Error }) => void;
 }): ObservabilityAdapter & {
   aiTraceSink: AiTraceSink;
   timings: ObservabilityReader;
   settings: FailureRecordingSettings;
 };
};
