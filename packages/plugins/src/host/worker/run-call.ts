/** The application injects the existing invocation and export-validation owners. */
/**
 * @file `runTier2Call()` — the worker-side half of one Tier-2 plugin call.
 *
 * Pure apart from the injected importer: import the plugin, validate its `definePlugin()` export
 * with the SAME check `loadPlugin()` uses, build the SAME capability-scoped SDK over the SAME
 * invocation backing the in-process path uses, run `setup()`, then either report the attached hooks
 * (`probe`) or run the beforeSave filter on one entry (`beforeSave`). Every failure becomes a
 * `{ ok: false, stage, error }` reply instead of a throw, so the server can tell "the plugin's code
 * failed" (a reply) from "the worker itself died or ran out of time" (a rejected call).
 *
 * The server-side manifest checks (integrity, sdkRange) have already run before any
 * request reaches this function; it never sees a plugin the loader has not cleared.
 */
import { traceIdsFromTraceparent, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { runTracedOperation } from "@jini-ai/core/errors/reporter";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { PluginSdkBinding, PluginModuleImportPort } from "../ports.js";
import type { BeforeSaveFilter } from "@jini-ai/core/contracts/plugin-sdk";
import type { CapabilityScopedSdkCoreDeps } from "../capability-sdk.js";

import { buildCapabilityScopedSdk } from "../capability-sdk.js";
import type { Tier2FailureStage, Tier2Reply, Tier2Request } from "./protocol.js";

export interface RunTier2CallRequired {
  readonly request: Tier2Request;
  readonly observability?: Pick<ObservabilityPort, "trackOperation">;
  /** Imports the plugin entry. The worker entry supplies real `import()` after registering the
   * `@jini-ai/plugin-sdk` resolver; tests supply a fake. */
  readonly importModule: PluginModuleImportPort;
  readonly pluginSdkBinding: PluginSdkBinding;
  readonly createInvocationCoreDeps: (required: { pluginId: string; declaredHooks: readonly string[] }, optional?: Record<string, never>) => {
    readonly coreDeps: CapabilityScopedSdkCoreDeps;
    capturedFilter(): BeforeSaveFilter | null;
  };
}

export type RunTier2CallOptional = Record<string, never>;

function failed(stage: Tier2FailureStage, error: unknown): Tier2Reply {
  return { ok: false, stage, error: error instanceof Error ? error.message : String(error) };
}

async function runBeforeSave(
  { pluginId, request, filter }: { pluginId: string; request: Extract<Tier2Request, { kind: "beforeSave" }>; filter: BeforeSaveFilter | null },
  _optional: Record<string, never> = {},
): Promise<Tier2Reply> {
  if (!filter) return failed("hook", `plugin '${pluginId}' attached no beforeSave filter`);

  let patch: unknown;
  try {
    patch = await filter(request.entry, request.ctx);
  } catch (error) {
    return failed("hook", error);
  }
  try {
    // postMessage would otherwise throw a DataCloneError outside any reply, which the server can
    // only see as a crashed worker; checking here keeps it a plugin-attributed hook failure.
    return { ok: true, kind: "beforeSave", patch: structuredClone(patch) };
  } catch (error) {
    return failed("hook", `plugin '${pluginId}' returned a value that cannot cross the worker boundary: ${(error as Error).message}`);
  }
}

/**
 * Runs one Tier-2 request against the plugin's code in the current thread.
 *
 * @returns A structured-clone-safe reply; never rejects for a plugin-side failure.
 * @complexity O(1) own work plus the plugin's import, setup and filter cost (bounded by the
 *   worker's timeout and heap limits on the server side, not here).
 */
export async function runTier2Call(required: RunTier2CallRequired, _optional: RunTier2CallOptional = {}): Promise<Tier2Reply> {
  const { request, observability } = required;
  if (!observability) return execute(required);
  const { traceparent } = request;
  const parent = typeof traceparent === "string" && traceIdsFromTraceparent({ traceparent }) ? { traceparent } : {};
  return runTracedOperation({
    name: request.kind === "probe" ? "plugin.probe" : "plugin.beforeSave",
    observability: { trackOperation: input => observability.trackOperation({ ...input, ...parent }) },
    work: () => execute(required),
  }, { completed: reply => ({ failed: !reply.ok, outcome: reply.ok ? "completed" : reply.stage }) });
}

async function execute(required: RunTier2CallRequired): Promise<Tier2Reply> {
  const { request, importModule, pluginSdkBinding, createInvocationCoreDeps } = required;
  const HOOK_CONTENT_ENTRY_BEFORE_SAVE = pluginSdkBinding.beforeSaveHook;
  const { pluginId, entryPath, capabilities, hooks } = request.plugin;

  let moduleValue: unknown;
  try {
    // The registered root when the host sent one; older hosts get the historical `<package>/server/<entry>` guess.
    const packageRoot = request.plugin.packageRoot ?? path.dirname(path.dirname(entryPath.startsWith("file:") ? fileURLToPath(entryPath) : entryPath));
    const imported = await importModule({ plugin: { pluginId, packageRoot }, modulePath: entryPath });
    if (typeof imported === "string") return failed("import", imported);
    moduleValue = { default: imported.exported };
  } catch (error) {
    return failed("import", error);
  }
  const plugin = pluginSdkBinding.readDefinedPlugin({ moduleValue });
  if (!plugin) return failed("export", `plugin '${pluginId}' does not default-export definePlugin(...)`);

  const invocation = createInvocationCoreDeps({ pluginId, declaredHooks: hooks });
  const sdk = buildCapabilityScopedSdk({ pluginId, capabilities, coreDeps: invocation.coreDeps, pluginSdkBinding });
  try {
    await plugin.definition.setup(sdk);
  } catch (error) {
    return failed("setup", error);
  }

  const filter = invocation.capturedFilter();
  if (request.kind === "probe") {
    return { ok: true, kind: "probe", hooks: filter ? [HOOK_CONTENT_ENTRY_BEFORE_SAVE] : [] };
  }
  return runBeforeSave({ pluginId, request, filter });
}
