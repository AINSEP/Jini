import { ToolInputError, isReadOnlyTool, type Principal, type ToolRegistry } from '@jini-ai/core';
import { principalIsReadOnlyConstrained } from '../core/read-only-tools.js';
import { createRoutingToolExecutor } from '../routing-tool-executor.js';
import type { ToolExecutor } from '../tool-executor-types.js';
import { snapshotToolDescriptors, type PreparedToolView } from '../tool-view.js';
import type { ToolCatalogQuery } from '../http/tool-catalog.js';
import { createRunToolCatalog } from './run-tool-catalog.js';
import type { Pad } from './ports.js';

export type PrepareRunTools<Scope> = (
  required: { runId: string; scope: Scope | null; principal: Principal }, optional?: { signal?: AbortSignal },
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
  prepare(required: { runId: string; scope: Scope | null; principal: Principal }, optional?: Pad): Promise<void>;
  get(required: { runId: string }, optional?: Pad): RunToolView | undefined;
  release(required: { runId: string }, optional?: Pad): Promise<void>;
  close(required: Pad, optional?: Pad): Promise<void>;
  readonly executor: ToolExecutor;
}

type Required<Scope> = {
  localRegistry: Pick<ToolRegistry, 'list' | 'has'>;
  localExecutor: ToolExecutor;
  prepareRun?: PrepareRunTools<Scope>;
  catalog?: (required: { registry: Pick<ToolRegistry, 'list'> }) => ToolCatalogQuery;
};

function scopedExecutor(
  { entry, routed, registry }: { entry: Entry; routed: ToolExecutor; registry: RunToolView['registry'] }, _optional: Pad = {},
): ToolExecutor {
  return {
    resumeConfirmation: args => routed.resumeConfirmation(args),
    cancel: args => routed.cancel(args),
    getAuditRecord: args => routed.getAuditRecord(args),
    execute: async (args, options = {}) => {
      if (entry.controller.signal.aborted || args.run.id !== entry.runId || args.principal.id !== entry.principalId || !registry.has({ toolId: args.toolId })) {
        throw new ToolInputError({ message: `tool "${args.toolId}" is not available for this run` });
      }
      const descriptor = registry.list({}).find(tool => tool.id === args.toolId);
      if (principalIsReadOnlyConstrained({ principal: args.principal }) && !isReadOnlyTool({ descriptor })) {
        throw new ToolInputError({ message: `tool "${args.toolId}" is not available to a read-only caller` });
      }
      const signals = [entry.controller.signal, ...(options.signal ? [options.signal] : [])];
      return routed.execute(args, { ...options, signal: AbortSignal.any(signals) });
    },
  };
}

function makeView(
  { entry, local, prepared, localExecutor, catalog }: { entry: Entry; local: ReturnType<typeof snapshotToolDescriptors>; prepared: PreparedToolView | undefined; localExecutor: ToolExecutor; catalog: Required<unknown>['catalog'] },
  _optional: Pad = {},
): RunToolView {
  // Reject all collisions instead of allowing a remote site to shadow desktop authority.
  const descriptors = snapshotToolDescriptors({ descriptors: [...local, ...(prepared?.descriptors ?? [])] });
  const localIds = new Set(local.map(tool => tool.id));
  const registry = Object.freeze({ list: (_required: Pad) => descriptors, has: ({ toolId }: { toolId: string }) => descriptors.some(tool => tool.id === toolId) });
  const routed = prepared ? createRoutingToolExecutor({ local: localExecutor, remote: prepared.executor, isLocal: ({ toolId }) => localIds.has(toolId) }) : localExecutor;
  return Object.freeze({ registry, executor: scopedExecutor({ entry, routed, registry }),
    ...(catalog ? { catalog: createRunToolCatalog({ registry, catalog: catalog({ registry }) }) } : {}),
  });
}

function viewExecutor({ entries }: { entries: Map<string, Entry> }, _optional: Pad = {}): ToolExecutor {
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
    cancel: args => { for (const entry of entries.values()) entry.view?.executor.cancel(args); },
    getAuditRecord: args => {
      for (const entry of entries.values()) {
        const record = entry.view?.executor.getAuditRecord(args);
        if (record) return record;
      }
      return null;
    },
  };
}

async function prepareView<Scope>(
  { args, entry, entries, release, deps }: {
    args: Parameters<RunToolViews<Scope>['prepare']>[0]; entry: Entry; entries: Map<string, Entry>;
    release: RunToolViews<Scope>['release']; deps: Required<Scope>;
  }, _optional: Pad = {},
): Promise<void> {
  const { localRegistry, localExecutor, prepareRun, catalog } = deps;
  try {
    const local = snapshotToolDescriptors({ descriptors: localRegistry.list({}) });
    const prepared = await prepareRun?.(args, { signal: entry.controller.signal });
    if (entry.controller.signal.aborted) {
      await prepared?.release?.({});
      throw new Error('run tool preparation was released');
    }
    entry.release = prepared?.release;
    entry.view = makeView({ entry, local, prepared, localExecutor, catalog });
  } catch (error) {
    if (entries.get(args.runId) === entry) await release({ runId: args.runId });
    throw error;
  }
}

/** One immutable discovery/execution pair per run, never keyed by a shared operator principal. */
export function createRunToolViews<Scope>(
  { localRegistry, localExecutor, prepareRun, catalog }: Required<Scope>, _optional: Pad = {},
): RunToolViews<Scope> {
  const entries = new Map<string, Entry>();
  const releasing = new Set<Promise<void>>();
  let closed = false;
  const release: RunToolViews<Scope>['release'] = async ({ runId }) => {
    const entry = entries.get(runId);
    if (!entry) return;
    entries.delete(runId);
    entry.controller.abort();
    const work = Promise.resolve().then(() => entry.release?.({}));
    releasing.add(work);
    void work.then(() => releasing.delete(work), () => releasing.delete(work));
    await work;
  };
  return {
    executor: viewExecutor({ entries }),
    get: ({ runId }) => entries.get(runId)?.view,
    release,
    close: async () => {
      closed = true;
      const results = await Promise.allSettled([...releasing, ...[...entries.keys()].map(runId => release({ runId }))]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
    prepare: async args => {
      if (closed || entries.has(args.runId)) throw new Error('run tool view is closed or already prepared');
      const entry: Entry = { controller: new AbortController(), principalId: args.principal.id, runId: args.runId, release: undefined };
      entries.set(args.runId, entry);
      await prepareView({ args, entry, entries, release, deps: { localRegistry, localExecutor,
        ...(prepareRun ? { prepareRun } : {}), ...(catalog ? { catalog } : {}),
      } });
    },
  };
}
