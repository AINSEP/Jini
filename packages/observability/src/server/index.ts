/** @file The server part of the observability module: opens the app's store, keeps message text out
 * of it unless asked, samples the process and hands out what the app records into and reads from.
 *
 * @agent-note The store is passed in; this entry imports `@jini-ai/core` and this package only.
 * Crash handlers belong to the app: it calls `fatal` from its own. Export is not built yet. */
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { noopAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import {
  createNoopObservabilityPort, type ObservabilityPort, type TraceClearRequest, type TraceClearResult,
} from '@jini-ai/core/contracts/observability';
import type {
  FatalCrashReporter, ObservabilityProcessRole, ObservabilityReader, ObservabilitySignalSink,
  ObservabilityStore, ObservabilityStoreOpener, ObservabilityStoreOptions, StoredErrorText,
} from '@jini-ai/core/contracts/observability-module';
import { createOffReader } from './off-reader.js';
import {
  createProcessWatch, type FreezeWatchOptions, type ProcessSamplingOptions, type ProcessWatch, type ProcessWatchHost,
} from './process-watch.js';

export {
  InvalidObservabilityInterval, type FreezeWatchOptions, type ProcessSamplingOptions, type ProcessWatchHost,
} from './process-watch.js';

export interface ObservabilityServerDependencies {
  readonly appName: string;
  readonly dataDir: string;
  /** For the local trace file, `openDefaultLocalTrace`. */
  readonly openStore: ObservabilityStoreOpener;
}

export interface ObservabilityServerOptions {
  /** Passed to the opener. `capture` left out is `'metadata'`: no prompts or results are saved. */
  readonly store?: ObservabilityStoreOptions | undefined;
  /** Which process this is, on samples and freezes. @default 'main' */
  readonly role?: ObservabilityProcessRole | undefined;
  /** Memory and processor samples. `false` takes none. A store that says it samples by itself gets
   * none from here whatever this says. */
  readonly sampling?: ProcessSamplingOptions | false | undefined;
  /** Event-loop freezes. `false` watches for none. */
  readonly freezes?: FreezeWatchOptions | false | undefined;
  readonly host?: Partial<ProcessWatchHost> | undefined;
}

/** What an app records into. Every member is always safe to call. */
export interface ObservabilityRecorder extends ObservabilitySignalSink {
  readonly observability: ObservabilityPort;
  readonly aiTraceSink: AiTraceSink;
  /** Runs `work`; if it blocks the process, the saved freeze carries `operation`. */
  measure<T>(input: { readonly operation: string; readonly work: () => T }): T;
}

export interface ObservabilityServer {
  /** `false` when the store could not open. The app runs on; nothing is saved. */
  readonly recording: boolean;
  readonly recorder: ObservabilityRecorder;
  readonly reader: ObservabilityReader;
  /** Absent when the store cannot save a crash before returning. */
  readonly fatal?: FatalCrashReporter;
  /** Absent when there is nothing this store can clear. */
  readonly clear?: (request: TraceClearRequest) => Promise<TraceClearResult>;
  /** Stops sampling and closes the store. */
  close(): Promise<void>;
}

/** The store would keep more, or less, error text than the app chose. Nothing was recorded. */
export class ObservabilityErrorTextMismatch extends Error {
  readonly code = 'observability_error_text_mismatch';
}

function requireErrorText(store: ObservabilityStore, asked: StoredErrorText | undefined): void {
  if (asked === undefined || store.errorText === asked) return;
  void Promise.resolve(store.close()).catch(() => {});
  const applied = store.errorText === undefined ? 'does not say what it keeps' : `keeps "${store.errorText}"`;
  throw new ObservabilityErrorTextMismatch(
    `The observability store was asked to keep error text as "${asked}" but ${applied}. Update the store's package, or ask for what it keeps.`,
  );
}

function recorderOver(store: ObservabilityStore | undefined, watch: ProcessWatch): ObservabilityRecorder {
  return {
    observability: store?.observability ?? createNoopObservabilityPort({}),
    aiTraceSink: store?.aiTraceSink ?? noopAiTraceSink,
    record: signal => { store?.signals?.record(signal); },
    measure: input => watch.measure(input),
  };
}

function storeAccess(store: ObservabilityStore | undefined): Pick<ObservabilityServer, 'reader' | 'fatal' | 'clear'> {
  const timings = store?.timings;
  const fatal = store?.fatal;
  const clear = store?.clear;
  return {
    reader: timings ?? createOffReader({}),
    ...(fatal === undefined ? {} : { fatal }),
    ...(clear === undefined ? {} : { clear }),
  };
}

function watchFor(store: ObservabilityStore | undefined, options: ObservabilityServerOptions): ProcessWatch {
  return createProcessWatch(
    { signals: store?.signals, role: options.role ?? 'main' },
    { sampling: store?.samplesResources === true ? false : options.sampling, freezes: options.freezes, host: options.host, onFailure: options.store?.onFailure },
  );
}

/**
 * Opens the store and starts watching the process.
 * @throws {ObservabilityErrorTextMismatch} The store does not apply the `errorText` that was asked for.
 * @throws {InvalidObservabilityInterval} A sampling or freeze setting is not a usable delay.
 */
export function createObservabilityServer(
  required: ObservabilityServerDependencies,
  optional: ObservabilityServerOptions = {},
): ObservabilityServer {
  const { appName, dataDir, openStore } = required;
  const store = openStore({ appName, dataDir }, { ...optional.store, capture: optional.store?.capture ?? 'metadata' });
  if (store !== undefined) requireErrorText(store, optional.store?.errorText);
  let watch: ProcessWatch;
  try {
    watch = watchFor(store, optional);
  } catch (error) {
    // A refused setting must not leave the store open behind it.
    void Promise.resolve(store?.close()).catch(() => {});
    throw error;
  }
  return {
    recording: store !== undefined,
    recorder: recorderOver(store, watch),
    ...storeAccess(store),
    close: async () => {
      watch.stop();
      await store?.close();
    },
  };
}
