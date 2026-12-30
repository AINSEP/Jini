import { randomUUID } from 'node:crypto';
import { ToolInputError, isReadOnlyTool, normalizeToolInput, type Principal, type ToolDescriptor, type ToolRegistry } from '@jini-ai/core';
import { compactCommandDescription } from '@jini-ai/core/tool-command-validation';
import { principalIsReadOnlyConstrained } from '../core/read-only-tools.js';
import { createRoutingToolExecutor } from '../routing-tool-executor.js';
import type { ExecutorExecute, NestedReadScope, ToolExecutor } from '../tool-executor-types.js';
import { needsAttendedApproval } from '../tool-executor-invocation.js';
import { commandFailure } from '../tool-command-validation.js';
import { snapshotToolDescriptors, type PreparedToolView } from '../tool-view.js';
import type { ToolCatalogQuery } from '../http/tool-catalog.js';
import { createRunToolCatalog, type RunToolCatalog, type RunToolCatalogFor } from './run-tool-catalog.js';
import { approveUnclassifiedTool, prepareFederatedApproval, type ReviewFederatedToolApproval } from './run-tool-approval.js';
import { auditRunCatalog, auditRunExecutor, type RunToolAttemptAudit } from './tool-attempt-audit.js';
import type { Pad } from './ports.js';
import type { LiveContract } from '../denial-explanations.js';

type RunViewInput<Scope> = { runId: string; scope: Scope | null; principal: Principal };

export type PrepareRunTools<Scope> = (
  required: RunViewInput<Scope>, optional?: { signal?: AbortSignal },
) => PreparedToolView | undefined | Promise<PreparedToolView | undefined>;
export interface RunToolView {
  readonly registry: Pick<ToolRegistry, 'list' | 'has'>;
  readonly executor: ToolExecutor;
  readonly catalog?: ToolCatalogQuery;
}
interface Entry {
  readonly controller: AbortController;
  readonly principalId: string;
  readonly runId: string;
  view?: RunToolView;
  release: PreparedToolView['release'];
}
export interface RunToolViews<Scope> {
  /** A replacement producer stages a new view without changing the currently admitted view. */
  prepare(required: RunViewInput<Scope>, optional?: { replace?: PrepareRunTools<Scope> }): Promise<void>;
  get(required: { runId: string }, optional?: Pad): RunToolView | undefined;
  release(required: { runId: string }, optional?: Pad): Promise<void>;
  close(required: Pad, optional?: Pad): Promise<void>;
  readonly executor: ToolExecutor;
}

type Required<Scope> = {
  localRegistry: Pick<ToolRegistry, 'list' | 'has' | 'listForModel'>;
  localExecutor: ToolExecutor & { execute: ExecutorExecute };
  attemptAudit?: RunToolAttemptAudit;
  prepareRun?: PrepareRunTools<Scope>;
  catalog?: (required: { registry: Pick<ToolRegistry, 'list'> }) => ToolCatalogQuery;
  catalogFor?: RunToolCatalogFor<Scope>;
  /** Undefined for tools whose availability is independent of a live frontend. */
  liveFrontend?: (required: { runId: string; toolId: string }) => boolean | undefined;
  /** The arguments discovery publishes now, for a frontend tool whose arguments name other tools. */
  liveContract?: (required: { runId: string; toolId: string }) => LiveContract | undefined;
  reviewFederatedApproval?: ReviewFederatedToolApproval<Scope>;
};

async function normalizeScopedInput({ input = {}, descriptor: { id, inputSchema } }: {
  input: unknown; descriptor: Pick<ToolDescriptor, 'id' | 'inputSchema'>;
}) {
  return (await normalizeToolInput({ input, registration: { descriptor: { id, inputSchema } } }, { deferUnknownFields: true })).input;
}

async function executeScoped({ args, options, routed, localIds, catalog, entry }: {
  args: Parameters<ToolExecutor['execute']>[0]; options: NonNullable<Parameters<ToolExecutor['execute']>[1]>;
  routed: ToolExecutor; localIds: ReadonlySet<string>; catalog: RunToolCatalog | undefined; entry: Entry;
}) {
  // A narrower run contract is a scope restriction, including for direct host callers.
  const commandContract = catalog?.commandFor({ id: args.toolId });
  const local = localIds.has(args.toolId);
  if (commandContract && !local) {
    // A remote executor owns its own wire contract and cannot receive a local validator closure.
    const input = 'reason' in commandContract ? args.input
      : await normalizeScopedInput({ input: args.input, descriptor: commandContract.command.descriptor });
    const blocked = commandFailure({ executionId: randomUUID, commandContract, input, toolId: args.toolId,
      validateCommandInput: options.validateCommandInput });
    if (blocked) return blocked;
  }
  const signals = [entry.controller.signal, ...(options.signal ? [options.signal] : [])];
  return routed.execute(args, { ...options, ...(local && commandContract ? { commandContract, validateCommandInput: true } : {}), signal: AbortSignal.any(signals) });
}

function matchesRun({ entry, args }: { entry: Entry; args: Parameters<ToolExecutor['execute']>[0] }): boolean {
  return !entry.controller.signal.aborted && args.run.id === entry.runId && args.principal.id === entry.principalId;
}

async function executeUnclassified({ request, descriptor, localExecutor }: {
  request: Parameters<typeof executeScoped>[0]; descriptor: ToolDescriptor;
  localExecutor: Required<unknown>['localExecutor'];
}) {
  const { args, options, entry } = request;
  const approvedArgs = { ...args, input: structuredClone(args.input) };
  const signal = AbortSignal.any([entry.controller.signal, options.signal ?? entry.controller.signal]);
  const decision = await approveUnclassifiedTool({ args: approvedArgs, descriptor, execute: localExecutor.execute, signal });
  if (decision.status !== 'completed') return decision;
  // Cancellation after approval still prevents a new remote request.
  signal.throwIfAborted();
  return executeScoped({ ...request, args: approvedArgs });
}

function captureNestedReadScope({ registry, localIds, catalog }: {
  registry: RunToolView['registry']; localIds: ReadonlySet<string>; catalog: RunToolCatalog | undefined;
}): NestedReadScope {
  return ({ toolId }) => {
    // A local script must retain the parent run's published allowlist and live frontend availability.
    if (!localIds.has(toolId) || !registry.has({ toolId }) || (catalog && !catalog.describe({ id: toolId }))) {
      throw new ToolInputError({ message: 'This tool is unavailable in the script.' });
    }
    return catalog?.commandFor({ id: toolId });
  };
}

function scopedExecutor(
  { entry, routed, registry, unclassified, catalog, localIds, localExecutor }: {
    entry: Entry; routed: ToolExecutor; registry: RunToolView['registry']; unclassified: ReadonlySet<string>;
    catalog: RunToolCatalog | undefined; localIds: ReadonlySet<string>; localExecutor: Required<unknown>['localExecutor'];
  }, _optional: Pad = {},
): ToolExecutor {
  const nestedReadScope = captureNestedReadScope({ registry, localIds, catalog });
  return {
    resumeConfirmation: args => routed.resumeConfirmation(args),
    cancel: args => routed.cancel(args),
    getAuditRecord: args => routed.getAuditRecord(args),
    execute: async (args, options = {}) => {
      if (!matchesRun({ entry, args })) {
        throw new ToolInputError({ message: `tool "${args.toolId}" is not available for this run` });
      }
      const descriptor = registry.list({}).find(tool => tool.id === args.toolId);
      if (!descriptor) throw new ToolInputError({ message: 'This tool is not available for this run.' });
      if (principalIsReadOnlyConstrained({ principal: args.principal }) && !isReadOnlyTool({ descriptor })) {
        throw new ToolInputError({ message: `tool "${args.toolId}" is not available to a read-only caller` });
      }
      // A remote adapter cannot weaken the host's known consent requirements.
      if (args.run.unattended && needsAttendedApproval(descriptor)) {
        throw new ToolInputError({ message: 'Nobody is watching this run. Use this tool from a chat where someone can approve the action.' });
      }
      // Only this process can use the captured scope closure. Remote tools own their own executor.
      const executionOptions = localIds.has(args.toolId) ? { ...options, nestedReadScope } : options;
      const request = { args, options: executionOptions, routed, localIds, catalog, entry };
      // The local card comes before an unclassified call goes to its owning executor.
      return unclassified.has(args.toolId)
        ? executeUnclassified({ request, descriptor, localExecutor })
        : executeScoped(request);
    },
  };
}

function descriptorRegistry(
  { descriptors }: { descriptors: ReturnType<typeof snapshotToolDescriptors> }, _optional: Pad = {},
): RunToolView['registry'] {
  return Object.freeze({ list: (_required: Pad) => descriptors, has: ({ toolId }: { toolId: string }) => descriptors.some(tool => tool.id === toolId) });
}

function modelRunRegistry({ descriptors, authoritativeCatalog }: {
  descriptors: ReturnType<typeof snapshotToolDescriptors>; authoritativeCatalog: RunToolCatalog | undefined;
}): RunToolView['registry'] {
  return descriptorRegistry({ descriptors: Object.freeze(descriptors.filter(tool =>
    !authoritativeCatalog || authoritativeCatalog.has({ id: tool.id }))) });
}

async function prepareCatalog<Scope>(
  { args, registry, deps }: {
    args: RunViewInput<Scope>; registry: RunToolView['registry']; deps: Required<Scope>;
  }, _optional: Pad = {},
): Promise<RunToolCatalog | undefined> {
  const liveFrontend = (id: string) => deps.liveFrontend?.({ runId: args.runId, toolId: id });
  const liveContract = (id: string) => deps.liveContract?.({ runId: args.runId, toolId: id });
  if (deps.catalogFor) {
    const catalog = await deps.catalogFor({ ...args, registry });
    return createRunToolCatalog({ registry, catalog }, { authoritative: true, liveFrontend, liveContract });
  }
  return deps.catalog ? createRunToolCatalog({ registry, catalog: deps.catalog({ registry }) }, { liveFrontend, liveContract }) : undefined;
}

/** The descriptor as discovery shows it now: the live contract replaces the registered one. */
function publishedDescriptor({ descriptor, contract }: { descriptor: ToolDescriptor; contract: LiveContract | undefined }): ToolDescriptor {
  if (!contract) return descriptor;
  const published = { ...descriptor };
  delete published.inputExample;
  return { ...published, ...contract };
}

function liveDiscoveryRegistry({ registry, runId, liveFrontend, liveContract }: {
  registry: RunToolView['registry']; runId: string; liveFrontend: Required<unknown>['liveFrontend'];
  liveContract: Required<unknown>['liveContract'];
}): RunToolView['registry'] {
  if (!liveFrontend) return registry;
  const isVisible = (toolId: string) => liveFrontend({ runId, toolId }) !== false;
  return Object.freeze({
    list: (required: Pad) => registry.list(required).filter(({ id }) => isVisible(id))
      .map(descriptor => publishedDescriptor({ descriptor, contract: liveContract?.({ runId, toolId: descriptor.id }) })),
    has: ({ toolId }: { toolId: string }) => registry.has({ toolId }) && isVisible(toolId),
  });
}

async function makeView<Scope>(
  { entry, local, prepared, args, deps }: {
    entry: Entry; local: ReturnType<typeof snapshotToolDescriptors>; prepared: PreparedToolView | undefined;
    args: RunViewInput<Scope>; deps: Required<Scope>;
  },
  _optional: Pad = {},
): Promise<RunToolView> {
  const { localExecutor } = deps;
  const { remote, unclassified } = await prepareFederatedApproval({
    descriptors: prepared?.descriptors ?? [], review: deps.reviewFederatedApproval, run: args,
  });
  // Reject all collisions instead of allowing a remote site to shadow desktop authority.
  // A hidden local tool still reserves its id so a remote cannot shadow it.
  const localIds = new Set(deps.localRegistry.list({}).map(tool => tool.id));
  for (const tool of remote) {
    if (localIds.has(tool.id)) throw new Error(`run tool collision: ${tool.id}`);
  }
  const descriptors = snapshotToolDescriptors({ descriptors: [...local, ...remote] });
  const fullRegistry = descriptorRegistry({ descriptors });
  const runCatalog = await prepareCatalog({ args, registry: fullRegistry, deps });
  const registry = modelRunRegistry({ descriptors, authoritativeCatalog: runCatalog });
  const routed = prepared ? createRoutingToolExecutor({ local: localExecutor, remote: prepared.executor, isLocal: ({ toolId }) => localIds.has(toolId) }) : localExecutor;
  const executor = auditRunExecutor({ inner: scopedExecutor({ entry, routed, registry, unclassified, catalog: runCatalog, localIds, localExecutor }), audit: deps.attemptAudit });
  const catalog = auditRunCatalog({ catalog: runCatalog, audit: deps.attemptAudit, runId: args.runId, principalId: args.principal.id });
  const discovery = liveDiscoveryRegistry({ registry, runId: args.runId, liveFrontend: deps.liveFrontend, liveContract: deps.liveContract });
  return Object.freeze({ registry: discovery, executor,
    ...(catalog ? { catalog } : {}),
  });
}

function viewExecutor({ entries }: { entries: Map<string, Entry> }, _optional: Pad = {}): ToolExecutor {
  const getAuditRecord: ToolExecutor['getAuditRecord'] = args => {
    for (const entry of entries.values()) {
      const record = entry.view?.executor.getAuditRecord(args);
      if (record) return record;
    }
    return null;
  };
  return {
    execute: async (args, options) => {
      const view = entries.get(args.run.id)?.view;
      if (!view) throw new ToolInputError({ message: 'run tool view is not available' });
      return view.executor.execute(args, options);
    },
    resumeConfirmation: args => {
      const owner = [...entries.values()].find(entry => entry.view?.executor.getAuditRecord(args));
      if (!owner?.view) throw new Error('confirmation owner is no longer available');
      owner.view.executor.resumeConfirmation(args);
    },
    cancel: args => {
      // Local audits are shared across views. Only runId identifies the owner, even after release.
      const record = getAuditRecord(args);
      if (record) {
        entries.get(record.runId)?.view?.executor.cancel(args);
        return;
      }
      // A remote executor may expose no audit. Each ignores executions it does not own.
      for (const entry of entries.values()) entry.view?.executor.cancel(args);
    },
    getAuditRecord,
  };
}

async function prepareView<Scope>(
  { args, entry, deps, prepareRun }: {
    args: RunViewInput<Scope>; entry: Entry; deps: Required<Scope>; prepareRun?: PrepareRunTools<Scope> | undefined;
  }, _optional: Pad = {},
): Promise<void> {
  // The run's discovery snapshot is detached. Compact here while the original example still has provenance.
  const visible = await (deps.localRegistry.listForModel?.({ principal: args.principal }) ?? deps.localRegistry.list({}));
  const local = snapshotToolDescriptors({ descriptors: visible.map(descriptor => compactCommandDescription({ descriptor })) });
  const prepared = await prepareRun?.(args, { signal: entry.controller.signal });
  if (entry.controller.signal.aborted) {
    await prepared?.release?.({});
    throw new Error('run tool preparation was released');
  }
  entry.release = prepared?.release;
  const view = await makeView({ entry, local, prepared, args, deps });
  if (entry.controller.signal.aborted) throw new Error('run tool preparation was released');
  entry.view = view;
}

type Entries = { active: Map<string, Entry>; staged: Map<string, Entry> };
type ReleaseEntry = (required: { entry: Entry }) => Promise<void>;

async function replaceView<Scope>(
  { args, next, entries, releaseEntry, deps, replace }: {
    args: RunViewInput<Scope>; next: Entry; entries: Entries; releaseEntry: ReleaseEntry;
    deps: Required<Scope>; replace: PrepareRunTools<Scope>;
  }, _optional: Pad = {},
): Promise<void> {
  const previous = entries.active.get(args.runId);
  if (!previous?.view || previous.principalId !== next.principalId || entries.staged.has(args.runId)) {
    throw new Error('run tool view is not available for replacement');
  }
  entries.staged.set(args.runId, next);
  try {
    await prepareView({ args, entry: next, deps, prepareRun: replace });
    // A release or close during discovery must not revive the run with the staged view.
    next.controller.signal.throwIfAborted();
  } catch (error) {
    if (entries.staged.get(args.runId) === next) {
      entries.staged.delete(args.runId);
      await releaseEntry({ entry: next });
    }
    throw error;
  }
  entries.staged.delete(args.runId);
  entries.active.set(args.runId, next);
  await releaseEntry({ entry: previous });
}

/** One immutable discovery/execution pair per run, never keyed by a shared operator principal. */
export function createRunToolViews<Scope>(
  deps: Required<Scope>, _optional: Pad = {},
): RunToolViews<Scope> {
  const entries = { active: new Map<string, Entry>(), staged: new Map<string, Entry>() };
  const releasing = new Set<Promise<void>>();
  let closed = false;
  const releaseEntry: ReleaseEntry = async ({ entry }) => {
    entry.controller.abort();
    const work = Promise.resolve().then(() => entry.release?.({}));
    releasing.add(work);
    void work.then(() => releasing.delete(work), () => releasing.delete(work));
    await work;
  };
  const release: RunToolViews<Scope>['release'] = async ({ runId }) => {
    const owned = [entries.active, entries.staged].flatMap(map => {
      const entry = map.get(runId);
      map.delete(runId);
      return entry ? [entry] : [];
    });
    await Promise.all(owned.map(entry => releaseEntry({ entry })));
  };
  return {
    executor: viewExecutor({ entries: entries.active }),
    get: ({ runId }) => entries.active.get(runId)?.view,
    release,
    close: async () => {
      closed = true;
      const results = await Promise.allSettled([...releasing, ...[...entries.active.keys()].map(runId => release({ runId }))]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
    prepare: async (args, { replace } = {}) => {
      if (closed) throw new Error('run tool view is closed or already prepared');
      const entry: Entry = { controller: new AbortController(), principalId: args.principal.id, runId: args.runId, release: undefined };
      if (replace) return replaceView({ args, next: entry, entries, releaseEntry, deps, replace });
      if (entries.active.has(args.runId)) throw new Error('run tool view is closed or already prepared');
      entries.active.set(args.runId, entry);
      try {
        await prepareView({ args, entry, deps, prepareRun: deps.prepareRun });
      } catch (error) {
        if (entries.active.get(args.runId) === entry) await release({ runId: args.runId });
        throw error;
      }
    },
  };
}
