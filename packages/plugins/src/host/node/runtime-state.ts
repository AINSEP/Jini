import type { AdminPluginDto } from "@jini-ai/core/contracts/site/cms-plugins";
import { PluginInvalidError } from "../activation.js";
import { PluginConflictError } from "../plugin-claims.js";
import { PluginInstallError } from "../plugin-tool-errors.js";
import { PluginLoadError } from "./loader.js";
import { PluginDiscoveryFault, pluginFailureStep } from "../boot-failure.js";
import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import { redactDiagnosticDetail } from "@jini-ai/core/redaction";
/**
 * @file The ONE typed state object every phase helper of the plugin runtime core shares (G08 split of
 * `createPluginRuntimeCore`). Built once per runtime; helpers take it as an argument instead of
 * capturing a half-built factory closure.
 * @agent-note Shared state: ONE hook registry (save AND preview), ONE contribution and provider
 * registry and ONE pending-attachment set per runtime. `closing` and `browserGeneration` are the only
 * scalars that change after construction.
 */
import path from "node:path";
import { createPluginContributionRegistry } from "../contributions.js";
import type { AdmittedBrowserProvider } from "../browser-providers.js";
import { createHookRegistry } from "../hook-registry.js";
import { createPluginModuleSnapshotLifecycle } from "./module-snapshot.js";
import type { PluginRuntimeCoreRequired, PluginRuntimeCoreOptional } from "./runtime-contracts.js";

export interface ProviderAttachment {
  readonly version: string;
  /** The load epoch the owner started; a different current epoch means this load is retired. */
  readonly epoch: number | undefined;
  readonly attached: Promise<void>;
}

export interface RuntimeState<TEvent, TOptions> {
  readonly required: PluginRuntimeCoreRequired<TEvent, TOptions>;
  readonly optional: PluginRuntimeCoreOptional<TEvent, TOptions>;
  readonly logger: Pick<Logger, "warn">;
  readonly runtimeBinding: PluginRuntimeCoreRequired<TEvent, TOptions>["hostBinding"] & { pluginSdkBinding: PluginRuntimeCoreRequired<TEvent, TOptions>["pluginSdkBinding"] };
  readonly installDir: string | undefined;
  readonly quarantineDeps: QuarantineDeps;
  readonly snapshots: ReturnType<typeof createPluginModuleSnapshotLifecycle> | undefined;
  bundledSync?: Promise<void>;
  readonly pendingAttachments: Set<Promise<void>>;
  closing: boolean;
  readonly loadedVersions: Map<string, string>;
  readonly startFailures: Map<string, NonNullable<AdminPluginDto["startFailure"]>>;
  readonly startAttempts: Map<string, symbol>;
  readonly browserProviders: Map<string, readonly AdmittedBrowserProvider[]>;
  browserGeneration: number;
  readonly pluginContributions: ReturnType<typeof createPluginContributionRegistry>;
  readonly providerContributions: ReturnType<typeof createPluginContributionRegistry>;
  readonly loadEpochs: Map<string, number>;
  /** In-flight bounded provider loads, so overlapping callers share one instead of retiring each other. */
  readonly providerAttachments: Map<string, ProviderAttachment>;
  readonly hookRegistry: ReturnType<typeof createHookRegistry>;
  readonly coreClaims: NonNullable<PluginRuntimeCoreOptional["coreClaims"]>;
}

/** Report a contained plugin failure without letting a diagnostic sink affect activation. */
export function warnPluginRuntimeFailure(
  { state, failure, step, message }: { state: Pick<RuntimeState<unknown, unknown>, "logger"> & { optional: { reporter?: Pick<ErrorReporter, "record"> } }; failure: unknown; step: string; message: string },
  _optional: Record<string, never> = {},
): void {
  const phase = pluginFailureStep(failure, step);
  const copy = recordFailureCopy({ error: failure, step: phase, operation: "plugin.runtime",
    message: phase === step ? message : `${message} (${phase})` }, { reporter: state.optional.reporter });
  try { state.logger.warn({ message: copy }); } catch { /* Activation and rollback own their outcomes. */ }
}

type QuarantineDeps = ReturnType<typeof createQuarantineDeps>;

function createQuarantineDeps<TEvent, TOptions>(
  { required, optional }: { required: PluginRuntimeCoreRequired<TEvent, TOptions>; optional: PluginRuntimeCoreOptional<TEvent, TOptions> },
  _options = {},
) {
  return { clock: required.clock, repo: required.activationRepo, onQuarantined: ({ pluginId }: { pluginId: string; workspaceId: string }) => {
    const tracker = optional.tracker?.();
    if (!tracker) return undefined;
    const { event, options } = required.quarantineTelemetry({ pluginId });
    return tracker.capture(event, options);
  } };
}

/** `onHookQuarantine` is the activation phase's hook-failure handler; it closes over the state this
 * function returns, so the registry and the state can reference each other without a half-built factory. */
export function createRuntimeState<TEvent, TOptions>(
  { required, optional, onHookQuarantine }: {
    required: PluginRuntimeCoreRequired<TEvent, TOptions>;
    optional: PluginRuntimeCoreOptional<TEvent, TOptions>;
    onHookQuarantine: (input: { pluginId: string; workspaceId: string; consecutiveFailures: number; reason: string }) => Promise<void>;
  },
  _options = {},
): RuntimeState<TEvent, TOptions> {
  const { installDir } = optional;
  return {
    required,
    optional,
    logger: optional.logger ?? createConsoleLogger({ prefix: "[plugin-runtime]" }),
    quarantineDeps: createQuarantineDeps({ required, optional }),
    runtimeBinding: { ...required.hostBinding, pluginSdkBinding: required.pluginSdkBinding },
    installDir,
    // The install directory owns versions; its sibling runtime directory owns executable graphs.
    snapshots: installDir === undefined ? undefined : createPluginModuleSnapshotLifecycle({ runtimeRoot: path.resolve(installDir) + "-runtime" }),
    pendingAttachments: new Set<Promise<void>>(),
    closing: false,
    loadedVersions: new Map<string, string>(),
    startFailures: new Map(),
    startAttempts: new Map(),
    browserProviders: new Map<string, readonly AdmittedBrowserProvider[]>(),
    browserGeneration: 0,
    pluginContributions: createPluginContributionRegistry({}),
    providerContributions: createPluginContributionRegistry({}),
    loadEpochs: new Map<string, number>(),
    providerAttachments: new Map<string, ProviderAttachment>(),
    hookRegistry: createHookRegistry({ pluginSdkBinding: required.pluginSdkBinding }, {
      ...(optional.failureThreshold === undefined ? {} : { failureThreshold: optional.failureThreshold }),
      onQuarantine: onHookQuarantine,
    }),
    coreClaims: optional.coreClaims ?? [],
  };
}

export class ProviderLoadTimeout extends Error {
  readonly code = "PLUGIN_PROVIDER_LOAD_TIMEOUT";
}

function pluginFailureTimestamp(nowMs: () => number): string {
  try {
    return new Date(nowMs()).toISOString();
  } catch {
    // A host clock failure must not leave the previous attempt's reason visible.
    return new Date().toISOString();
  }
}

function pluginStartCode(error: unknown): string | undefined | null {
  if (error instanceof PluginDiscoveryFault) return error.code;
  if (error instanceof ProviderLoadTimeout) return error.code;
  if (error instanceof PluginLoadError) return error.reason;
  if (error instanceof PluginConflictError) return "PLUGIN_CONFLICT";
  if (error instanceof PluginInvalidError) return "PLUGIN_INVALID";
  if (error instanceof PluginInstallError && error.code === "PLUGIN_INSTALL_BUSY") return error.code;
  return null;
}

function pluginStartError({ error, fallback }: { error: unknown; fallback?: { reason: string; code: string } }): Omit<NonNullable<AdminPluginDto["startFailure"]>, "at"> {
  const code = pluginStartCode(error);
  if (code === null || !(error instanceof Error)) {
    return fallback ?? { reason: "The plugin was installed but could not be activated. Review the activation error before enabling it again." };
  }
  // This reason is kept for the admin view, so keep the typed message through the shared redactor.
  const reason = redactDiagnosticDetail({ input: error.message });
  return { reason, ...(code === undefined ? {} : { code }) };
}

/** Record a safe start reason without letting diagnostics replace the actual rejection. */
export function recordPluginStartFailure<E, O>({ state, pluginId, error, fallback }: {
  state: RuntimeState<E, O>; pluginId: string; error: unknown; fallback?: { reason: string; code: string };
}): void {
  try {
    state.startFailures.set(pluginId, { at: pluginFailureTimestamp(() => state.required.clock.nowMs()),
      ...pluginStartError({ error, ...(fallback && { fallback }) }) });
  } catch { /* Failure reporting must never replace the original rejection. */ }
}

/** A disabled plugin or a newer attempt owns the result even if an older load settles later. */
export async function trackPluginStart<E, O>(
  { state, pluginId, start }: { state: RuntimeState<E, O>; pluginId: string; start: () => Promise<void> },
): Promise<void> {
  const attempt = Symbol();
  state.startAttempts.set(pluginId, attempt);
  try {
    await start();
    if (state.startAttempts.get(pluginId) === attempt) state.startFailures.delete(pluginId);
  } catch (error) {
    if (state.startAttempts.get(pluginId) === attempt) {
      recordPluginStartFailure({ state, pluginId, error });
    }
    throw error;
  } finally {
    if (state.startAttempts.get(pluginId) === attempt) state.startAttempts.delete(pluginId);
  }
}
