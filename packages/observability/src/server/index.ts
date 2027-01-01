import { readTrackerValue } from '@jini-ai/core/errors/idioms';
/** @file The server part of the observability module: opens the app's store, keeps message text out
 * of it unless asked, samples the process and hands out what the app records into and reads from.
 *
 * @agent-note The store is passed in; this entry imports `@jini-ai/core` and this package only.
 * Crash handlers belong to the app: it calls `fatal` from its own. Export is off unless the app passes
 * an exporter and settings that turn it on. */
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { noopAiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import {
  createNoopObservabilityPort, type ObservabilityPort, type ProductAnalyticsPort, type TraceClearRequest, type TraceClearResult,
} from '@jini-ai/core/contracts/observability';
import type {
  FatalCrashReporter, ObservabilityExporterFactory, ObservabilityExportSettings, ObservabilityExportStatus, ObservabilityLosses,
  ObservabilityProcessRole, ObservabilitySignalSink, ObservabilityStore,
  ObservabilityStoreOpener, ObservabilityStoreOptions, RunawaySettings, StoredErrorText,
} from '@jini-ai/core/contracts/observability-module';
import { createServerExport, type ServerExport } from './export/index.js';
import { waitForStoreClose } from './export/pipeline.js';
import { createOffReader } from './off-reader.js';
import {
  createProcessWatch, nodeHost, type FreezeWatchOptions, type ProcessSamplingOptions, type ProcessWatch, type ProcessWatchHost,
} from './process-watch.js';
import { combineObservabilityPorts } from '../fanout.js';
import type { ObservabilityWarningOptions, ServerRunaway } from './runaway.js';
import { createServerWarnings, type ServerWarnings } from './warnings.js';
import { runObservabilitySelfTest } from './self-test.js';
import type { ObservabilitySelfTestResult } from '../self-test-result.js';

export { readRecorderHealthSignals } from './health-signals.js';

export type { ObservabilitySelfTestCheck, ObservabilitySelfTestResult } from '../self-test-result.js';

export { createCpuShareReader } from '@jini-ai/core/contracts/observability-module';
export {
  InvalidObservabilityInterval, type FreezeWatchOptions, type ProcessSamplingOptions, type ProcessWatchHost,
} from './process-watch.js';
export { InvalidObservabilityExportTarget } from './export/index.js';
export type { ObservabilityWarningOptions } from './runaway.js';
export { InvalidRunawaySetting } from '../runaway/settings.js';
export { createStartupStepRecorder, type StartupStepRecorderOptions, type StartupStepRecorderRequired } from './startup-steps.js';

export interface ObservabilityServerDependencies {
  readonly appName: string;
  readonly dataDir: string;
  /** For the local trace file, `openDefaultLocalTrace`. */
  readonly openStore: ObservabilityStoreOpener;
}

/** Omit `dataDir` when the opener can find the host's shared local directory itself. */
interface ObservabilityServerSharedDirectory {
  readonly appName: string;
  readonly dataDir?: undefined;
  readonly openStore: (
    required: { readonly appName: string }, options?: ObservabilityStoreOptions,
  ) => ObservabilityStore | undefined;
}

export interface ObservabilityServerOptions {
  /** Passed to the opener. `capture` left out is `'metadata'`: no prompts or results are saved.
   * `errorText` left out is `'redacted'`: errors keep their masked message and stack. */
  readonly store?: ObservabilityStoreOptions | undefined;
  /** Which process this is, on samples and freezes. @default 'main' */
  readonly role?: ObservabilityProcessRole | undefined;
  /** Memory and processor samples. `false` takes none. A store that says it samples by itself gets
   * none from here whatever this says.
   * That protection covers the current process. A supplied agent inventory is sampled independently. */
  readonly sampling?: ProcessSamplingOptions | false | undefined;
  /** Event-loop freezes. `false` watches for none. */
  readonly freezes?: FreezeWatchOptions | false | undefined;
  readonly host?: Partial<ProcessWatchHost> | undefined;
  /** Sends to an outside service. Without it there is no export. */
  readonly exporter?: ObservabilityExporterFactory | undefined;
  /** Absent, or `enabled: false`, sends nothing. */
  readonly exportSettings?: ObservabilityExportSettings | undefined;
  /** Reads a secret the settings name, when the exporter needs it. */
  readonly resolveCredential?: ((ref: string) => Promise<string | undefined>) | undefined;
  /** Warns when work does not stop, and saves each warning. On by default when the store can save and
   * read them. `false` counts nothing and starts no timer for it. */
  readonly warnings?: ObservabilityWarningOptions | false | undefined;
}

/** What an app records into. Every member is always safe to call. */
export interface ObservabilityRecorder extends ObservabilitySignalSink {
  readonly observability: ObservabilityPort;
  readonly aiTraceSink: AiTraceSink;
  /** Present when the local store enables anonymous product events. */
  readonly productAnalytics?: ProductAnalyticsPort;
  /** Runs `work`; if it blocks the process, the saved freeze carries `operation`. */
  measure<T>(input: { readonly operation: string; readonly work: () => T }): T;
}

export interface ObservabilityServer {
  /** `false` until the store has opened, if it cannot open, and once closing begins. */
  readonly recording: boolean;
  readonly recorder: ObservabilityRecorder;
  readonly reader: NonNullable<ObservabilityStore['timings']>;
  /** Absent when the store cannot save a crash before returning. */
  readonly fatal?: FatalCrashReporter;
  /** Saves a made-up error, reads it back and checks it was masked. It sends nothing outside. Absent
   * when the store cannot look one error up, which includes one that could not open. */
  readonly selfTest?: () => Promise<ObservabilitySelfTestResult>;
  /** Absent when there is nothing this store can clear. */
  readonly clear?: (request: TraceClearRequest) => Promise<TraceClearResult>;
  /** Empty when the app passed no exporter, or export was never turned on. */
  exportStatus(): Promise<readonly ObservabilityExportStatus[]>;
  /** How many records were lost before saving, since this server was made. */
  readLosses(): Promise<ObservabilityLosses>;
  /** Changes what is sent while running. Throws, and changes nothing, when the settings are refused.
   * Ignored after closing starts. Absent without an exporter. */
  readonly applyExportSettings?: (settings: ObservabilityExportSettings) => void;
  /** Changes the warning limits while running; what was counted is kept. Throws, and changes nothing,
   * when a value is refused. Ignored after closing starts. Absent when warnings are off. */
  readonly applyWarningSettings?: (settings: Partial<RunawaySettings>) => void;
  /** Stops sampling, sends what is waiting and closes the store. */
  close(): Promise<void>;
}

/** The store would keep more, or less, error text than the app chose. Nothing was recorded. */
export class ObservabilityErrorTextMismatch extends Error {
  readonly code = 'observability_error_text_mismatch';
}

function requireErrorText(store: ObservabilityStore, asked: StoredErrorText | undefined): void {
  if (asked === undefined || store.errorText === asked) return;
  const applied = store.errorText === undefined ? 'does not say what it keeps' : `keeps "${store.errorText}"`;
  throw new ObservabilityErrorTextMismatch(
    `The observability store was asked to keep error text as "${asked}" but ${applied}. Update the store's package, or ask for what it keeps.`,
  );
}

const UNCOUNTED = 'Records still waiting to be written when a process was killed are lost and are not counted.';

function localStatus(store: ObservabilityStore | undefined) {
  if (!store) return 'store unavailable';
  return readTrackerValue({ read: () => store.opened?.() === false ? 'store not open' : 'connected' }) ?? 'status unavailable';
}

function runtimeStats(store: ObservabilityStore | undefined, note = UNCOUNTED) {
  return readTrackerValue({ read: () => ({ note, ...store?.recordingStats?.() }) })
    ?? { note: note + ' Recorder statistics unavailable.' };
}

/** The store counts what it could not save; this adds what was left out before reaching it. */
function connections({ store, sending }: ServerParts, closed: boolean) {
  const local = closed ? 'closed' : localStatus(store);
  const destination = closed ? 'closed' : 'connected';
  return { local, ai: store?.aiTraceSink ? local : 'no sink', signals: store?.signals ? local : 'no sink',
    export: sending ? destination : 'not configured' };
}

function countLosses({ store }: ServerParts, recorders: () => Record<string, string>) {
  const counts = { browser: 0, refused: 0, save: 0, dropped: 0 };
  let skipped = 0;
  return {
    countLost: ({ count, source }: { count: number; source?: 'browser' | 'refused' | 'save' }) => {
      if (!Number.isSafeInteger(count) || count <= 0) return;
      counts[source ?? 'dropped'] += count;
      try {
        if (store?.signals?.countLost !== undefined) {
          store.signals.countLost({ count });
          if (store.droppedWrites !== undefined) return;
        }
      } catch { /* An unavailable store can still be counted in this process. */ }
      skipped += count;
    },
    readLosses: async (): Promise<ObservabilityLosses> => {
      const written = await writtenLosses(store);
      const stats = runtimeStats(store, written.note);
      return { ...written, ...stats, notSaved: (store?.droppedWrites?.() ?? 0) + skipped,
        browserDropped: counts.browser, recorders: recorders(),
        dropped: (stats.dropped ?? 0) + counts.dropped, refused: (stats.refused ?? 0) + counts.refused,
        failedToSave: (stats.failedToSave ?? 0) + counts.save };
    },
  };
}

/** A count that cannot be read is said to be so: left out in silence it would read as none. */
async function writtenLosses(store: ObservabilityStore | undefined): Promise<Pick<ObservabilityLosses, 'inStore' | 'inStoreUnread' | 'note'>> {
  try {
    const inStore = await store?.storedLosses?.();
    return { note: UNCOUNTED, ...(inStore === undefined ? {} : { inStore }) };
  } catch {
    return { inStoreUnread: true, note: `${UNCOUNTED} The count written in the store could not be read.` };
  }
}

/** Keep the store's capture policy and optional methods for hosts that record without export. */
function guardAiSink(sink: AiTraceSink, failed: (error: unknown) => void): AiTraceSink {
  const guard = <Input>(record: (input: Input) => void) => (input: Input) => {
    try { record.call(sink, input); } catch (error) { failed(error); }
  };
  const { capture, turnStarted, toolStarted, recordPayload, flush, shutdown } = sink;
  return {
    ...(capture === undefined ? {} : { capture }),
    get keepsErrorText() { return sink.keepsErrorText === true; },
    record: guard(sink.record),
    ...(turnStarted === undefined ? {} : { turnStarted: guard(turnStarted) }),
    ...(toolStarted === undefined ? {} : { toolStarted: guard(toolStarted) }),
    ...(recordPayload === undefined ? {} : { recordPayload: guard(recordPayload) }),
    ...(flush === undefined ? {} : { flush: flush.bind(sink) }),
    ...(shutdown === undefined ? {} : { shutdown: shutdown.bind(sink) }),
  };
}

function notifyFailure(onFailure: ObservabilityStoreOptions['onFailure'], error: unknown): void {
  const failure = error instanceof Error ? error : new Error('Observability recording failed', { cause: error });
  // Reporter failures cannot stop the host, including rejected notifications.
  void new Promise(resolve => resolve(onFailure?.({ error: failure }))).catch(() => {});
}

/** What one server is made of. */
interface ServerParts {
  readonly store: ObservabilityStore | undefined;
  readonly watch: ProcessWatch;
  readonly sending: ServerExport | undefined;
  readonly warnings: ServerWarnings | undefined;
}

type RecordingPorts = Pick<ObservabilityRecorder, 'observability' | 'aiTraceSink'>;

/** The store's own ports. A record that cannot be saved is reported and never reaches the caller. */
function storedBy(store: ObservabilityStore | undefined, failed: (error: unknown) => void): RecordingPorts {
  const port = store?.observability ?? createNoopObservabilityPort({});
  const guarded = combineObservabilityPorts({ ports: [port] }, {
    onFailure: () => failed(new Error('Observability port could not record')),
  });
  return {
    observability: port.crashUpload === undefined ? guarded : { ...guarded, crashUpload: port.crashUpload.bind(port) },
    aiTraceSink: store === undefined ? noopAiTraceSink : guardAiSink(store.aiTraceSink, failed),
  };
}

/** The same ports, seen first by the export or the warnings when there are any. */
function seenBy(by: { port: ServerExport['port']; aiTraceSink: ServerExport['aiTraceSink'] } | undefined, ports: RecordingPorts): RecordingPorts {
  if (by === undefined) return ports;
  return { observability: by.port(ports.observability), aiTraceSink: by.aiTraceSink(ports.aiTraceSink) };
}

function recorderOver(
  { store, watch, sending, warnings }: ServerParts,
  { countLost }: Required<Pick<ObservabilityRecorder, 'countLost'>>,
  onFailure: ObservabilityStoreOptions['onFailure'],
): ObservabilityRecorder {
  const failed = (error: unknown): void => {
    countLost({ count: 1, source: 'save' });
    notifyFailure(onFailure, error);
  };
  const runaway = warnings?.runaway;
  return {
    // Counting goes outermost, ahead of anything that folds or drops a record.
    ...seenBy(runaway, seenBy(sending, storedBy(store, failed))),
    record: signal => {
      runaway?.signal(signal);
      try {
        store?.signals?.record(signal);
        if (signal.kind === 'page_paint') recordProductPageView(store?.productAnalytics, failed);
      } catch (error) { failed(error); }
    },
    countLost,
    measure: input => watch.measure(input),
    // Hosts capture named events through the local store independently of export.
    ...(store?.productAnalytics === undefined ? {} : { productAnalytics: store.productAnalytics }),
  };
}

/** Count a completed view once, using only a fixed label. The store's local writer ignores identity. */
function recordProductPageView(analytics: ProductAnalyticsPort | undefined, failed: (error: unknown) => void): void {
  if (analytics === undefined) return;
  void Promise.resolve(analytics.capture({ name: 'page_view', userId: 'anonymous' })).catch(failed);
}

/** What the app itself saves decides what an export may carry. A store that does not say what it
 * keeps is taken at what it was asked for. */
function savesErrorText(store: ObservabilityStore | undefined, asked: ObservabilityStoreOptions | undefined): boolean {
  return (store?.errorText ?? asked?.errorText ?? 'redacted') === 'redacted';
}

/** Export reads error text and group ids with the settings the store was given. */
function exportedTextSettings(store: ObservabilityStoreOptions | undefined, saved: () => boolean) {
  return {
    saved, homeDir: store?.homeDir, exactSecrets: store?.exactSecrets ?? [],
    appRoot: store?.appRoot, minifiedOrigins: store?.minifiedOrigins,
  };
}

function exportFor(options: ObservabilityServerOptions, saved: () => boolean): ServerExport | undefined {
  const { exporter, exportSettings, store, role } = options;
  if (exporter === undefined) return undefined;
  return createServerExport({
    exporter, resolveCredential: options.resolveCredential ?? (async () => undefined),
    appVersion: store?.appVersion ?? null, role: role ?? 'main',
    text: exportedTextSettings(store, saved),
  }, { settings: exportSettings, onFailure: store?.onFailure });
}

function exportAccess(sending: ServerExport | undefined, isClosing: () => boolean): Pick<ObservabilityServer, 'exportStatus' | 'applyExportSettings'> {
  return {
    exportStatus: async () => sending?.pipeline.status() ?? [],
    ...(sending === undefined ? {} : {
      applyExportSettings: (settings: ObservabilityExportSettings) => {
        // The pipeline can still be flushing while the server is already closing.
        if (!isClosing()) sending.pipeline.apply(settings);
      },
    }),
  };
}

/** The app's own store options, with what it left out filled in. */
function storeDefaults(options: ObservabilityServerOptions): ObservabilityStoreOptions {
  return {
    ...options.store, capture: options.store?.capture ?? 'metadata',
    localProductAnalytics: options.store?.localProductAnalytics ?? true,
    // Asked for by name, so an opener cannot drop messages just because prompts are not saved.
    errorText: options.store?.errorText ?? 'redacted',
    // Kept on the launch record: the next start under this role reports one that never stopped.
    processRole: options.store?.processRole ?? options.role ?? 'main',
  };
}

/** The app's own options, plus this process's role and the hook that offers an imported crash for
 * export. */
function storeOptions(options: ObservabilityServerOptions, sending: ServerExport | undefined): ObservabilityStoreOptions {
  const base = storeDefaults(options);
  if (sending === undefined) return base;
  return {
    ...base,
    onCrashImported: (crash) => {
      try {
        sending.crashImported(crash);
      } finally {
        // A host notification is independent of the exporter and may itself fail.
        void new Promise(resolve => resolve(options.store?.onCrashImported?.(crash)))
          .catch(error => notifyFailure(options.store?.onFailure, error));
      }
    },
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

function selfTestAccess(store: ObservabilityStore | undefined): Pick<ObservabilityServer, 'selfTest'> {
  const readError = store?.timings?.readError?.bind(store.timings);
  if (store === undefined || readError === undefined) return {};
  // The store's own port: the recorder's also offers each error for export.
  const reportError: ObservabilityPort['reportError'] = report => store.observability.reportError(report);
  return { selfTest: () => runObservabilitySelfTest({ reportError, readError }) };
}

function warningsFor(
  { warnings, host, role, store: asked }: ObservabilityServerOptions, store: ObservabilityStore | undefined,
): ServerWarnings | undefined {
  return createServerWarnings(
    { options: warnings, store, host: nodeHost(host ?? {}), role: role ?? 'main' }, { onFailure: asked?.onFailure },
  );
}

/** Where the process watch saves. With warnings on they are told of each freeze too, so freezes are
 * watched even when the store has nowhere to put one. */
function watchSignals(store: ObservabilityStore | undefined, runaway: ServerRunaway | undefined): ObservabilitySignalSink | undefined {
  if (runaway === undefined) return store?.signals;
  return {
    record: signal => {
      runaway.freeze(signal);
      store?.signals?.record(signal);
    },
  };
}

function watchFor(
  store: ObservabilityStore | undefined, runaway: ServerRunaway | undefined, options: ObservabilityServerOptions,
): ProcessWatch {
  // Samples are only for saving: the warnings read the processor and memory themselves.
  return createProcessWatch(
    { signals: watchSignals(store, runaway), role: options.role ?? 'main' },
    { sampling: store?.signals === undefined ? false : options.sampling, sampleCurrent: store?.samplesResources !== true,
      freezes: options.freezes, host: options.host, onFailure: options.store?.onFailure },
  );
}

function warningAccess(runaway: ServerRunaway | undefined, isClosing: () => boolean): Pick<ObservabilityServer, 'applyWarningSettings'> {
  if (runaway === undefined) return {};
  return { applyWarningSettings: settings => { if (!isClosing()) runaway.configure(settings); } };
}

function liveServer(parts: ServerParts, onFailure: ObservabilityStoreOptions['onFailure']): ObservabilityServer {
  const { store, watch, sending, warnings } = parts;
  const runaway = warnings?.runaway;
  const losses = countLosses(parts, () => connections(parts, closing !== undefined));
  // A lazy store opens now so recording status reflects reality. If it cannot open it reports that
  // itself, on the first record it loses.
  const opening = store?.open?.().catch(() => {});
  void Promise.resolve(opening).then(() => warnings?.restore());
  let closing: Promise<void> | undefined;
  const close = async () => {
    try {
      watch.stop();
      runaway?.stop();
    } finally {
      const storeClosing = (async () => {
        await opening;
        await store?.close();
      })();
      if (sending !== undefined) await sending.pipeline.close(storeClosing);
      else await (opening === undefined ? storeClosing : waitForStoreClose(storeClosing));
    }
  };
  return {
    get recording() { return closing === undefined && store !== undefined && (store.opened?.() ?? true); },
    recorder: recorderOver(parts, losses, onFailure),
    readLosses: losses.readLosses,
    ...storeAccess(store),
    ...exportAccess(sending, () => closing !== undefined),
    ...warningAccess(runaway, () => closing !== undefined),
    ...selfTestAccess(store),
    close: () => closing ??= Promise.resolve().then(close),
  };
}

/** Run each startup cleanup even when another one throws or rejects. */
function releaseStartup(close: () => unknown): void {
  void new Promise(resolve => resolve(close())).catch(() => {});
}

/**
 * Opens the store and starts watching the process.
 * @throws {ObservabilityErrorTextMismatch} The store does not apply the `errorText` that was asked for.
 * @throws {InvalidObservabilityInterval} A sampling or freeze setting is not a usable delay.
 * @throws {InvalidRunawaySetting} A warning setting is outside its range.
 */
export function createObservabilityServer(
  required: ObservabilityServerDependencies | ObservabilityServerSharedDirectory,
  optional: ObservabilityServerOptions = {},
): ObservabilityServer {
  const { appName, dataDir } = required;
  let store: ObservabilityStore | undefined;
  let watch: ProcessWatch | undefined;
  let warnings: ServerWarnings | undefined;
  const sending = exportFor(optional, () => savesErrorText(store, optional.store));
  try {
    const options = storeOptions(optional, sending);
    store = dataDir === undefined
      ? required.openStore({ appName }, options)
      : required.openStore({ appName, dataDir }, options);
    if (store !== undefined) requireErrorText(store, optional.store?.errorText);
    warnings = warningsFor(optional, store);
    watch = watchFor(store, warnings?.runaway, optional);
    return liveServer({ store, watch, sending, warnings }, optional.store?.onFailure);
  } catch (error) {
    releaseStartup(() => watch?.stop());
    releaseStartup(() => warnings?.runaway.stop());
    releaseStartup(() => sending?.pipeline.close());
    releaseStartup(() => store?.close());
    throw error;
  }
}
