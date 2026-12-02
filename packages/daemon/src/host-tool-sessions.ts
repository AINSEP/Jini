import { isReadOnlyTool, type Principal, type ToolRegistry } from '@jini-ai/core';
import { ClientFacingError, type SseSchedulerPort } from '@jini-ai/core/contracts/server';
import { constrainPrincipalToReadOnlyTools, principalIsReadOnlyConstrained } from './core/read-only-tools.js';
import type { ToolExecutor } from './tool-executor-types.js';
import { snapshotToolDescriptors, type PreparedToolView } from './tool-view.js';

type Pad = Record<string, never>;
export interface HostToolScope { readonly principal: Principal; readonly workspaceId: string; readonly runId: string }
export interface HostToolSessionInfo { readonly id: string; readonly workspaceId: string; readonly runId: string; readonly expiresAt: number }
export interface HostToolSession extends HostToolSessionInfo {
  readonly principal: Principal;
  readonly registry: Pick<ToolRegistry, 'list'>;
  readonly executor: ToolExecutor;
  readonly signal: AbortSignal;
}
export interface HostToolSessions {
  issue(required: HostToolScope, optional?: { signal?: AbortSignal }): Promise<HostToolSessionInfo>;
  resolve(required: HostToolScope & { id: string }, optional?: Pad): HostToolSession;
  revoke(required: HostToolScope & { id: string }, optional?: Pad): Promise<void>;
  revokeRun(required: { workspaceId: string; runId: string }, optional?: Pad): Promise<void>;
  close(required: Pad, optional?: Pad): Promise<void>;
}
export interface HostToolSessionsRequired {
  readonly now: () => number;
  /** Opaque resource id, not an authentication credential. Every operation also requires owner-session authentication. */
  readonly mintId: (required: Pad, optional?: Pad) => string;
  /** The adapter must authorize both workspace and run using this server-verified principal. */
  readonly prepare: (required: HostToolScope, optional?: { signal?: AbortSignal }) => PreparedToolView | Promise<PreparedToolView>;
  readonly scheduler: SseSchedulerPort;
}
interface Reservation {
  readonly scope: HostToolScope;
  readonly info: HostToolSessionInfo;
  readonly controller: AbortController;
  timer: unknown;
  session?: HostToolSession;
  release: PreparedToolView['release'];
}
export function toolSessionRefusal(_required: Pad = {}, _optional: Pad = {}): never {
  throw new ClientFacingError({ apiError: { code: 'FORBIDDEN', message: 'Tool grant is unavailable for this principal, workspace, or run.' } });
}

function bindSession(
  { record, prepared, resolve }: { record: Reservation; prepared: PreparedToolView; resolve: HostToolSessions['resolve'] }, _optional: Pad = {},
): HostToolSession {
  const descriptors = snapshotToolDescriptors({ descriptors: prepared.descriptors });
  const registry = Object.freeze({ list: (_required: Pad) => descriptors });
  const executor: ToolExecutor = {
    resumeConfirmation: args => prepared.executor.resumeConfirmation(args),
    cancel: args => prepared.executor.cancel(args),
    getAuditRecord: args => prepared.executor.getAuditRecord(args),
    execute: async (args, options = {}) => {
      resolve({ ...record.scope, id: record.info.id });
      if (args.run.id !== record.scope.runId || args.principal.id !== record.scope.principal.id || !descriptors.some(tool => tool.id === args.toolId)) toolSessionRefusal();
      const constrained = principalIsReadOnlyConstrained({ principal: args.principal }) || principalIsReadOnlyConstrained({ principal: record.scope.principal });
      if (constrained && !isReadOnlyTool({ descriptor: descriptors.find(tool => tool.id === args.toolId) })) toolSessionRefusal();
      const principal = constrained ? constrainPrincipalToReadOnlyTools({ principal: record.scope.principal }) : record.scope.principal;
      return prepared.executor.execute({ ...args, principal }, {
        ...options, signal: AbortSignal.any([record.controller.signal, ...(options.signal ? [options.signal] : [])]),
      });
    },
  };
  return Object.freeze({ ...record.info, principal: record.scope.principal, registry, executor, signal: record.controller.signal });
}

function createReservations(
  { scheduler }: Pick<HostToolSessionsRequired, 'scheduler'>, _optional: Pad = {},
) {
  const records = new Map<string, Reservation>();
  const releasing = new Set<Promise<void>>();
  const failures: unknown[] = [];
  const remove = ({ id }: { id: string }): Promise<void> => {
    const record = records.get(id);
    if (!record) return Promise.resolve();
    records.delete(id);
    scheduler.cancel({ handle: record.timer });
    record.controller.abort();
    const work = Promise.resolve().then(() => record.release?.({}));
    releasing.add(work);
    void work.then(() => releasing.delete(work), () => releasing.delete(work));
    return work;
  };
  const removeAll = async ({ ids }: { ids: readonly string[] }): Promise<void> => {
    const results = await Promise.allSettled([...ids.map(id => remove({ id })), ...releasing]);
    const first = results.find(result => result.status === 'rejected');
    if (first) throw first.reason;
    if (failures.length) throw failures.shift();
  };
  return { records, remove, removeAll, failures };
}

function resolveSession(
  { state, now }: { state: ReturnType<typeof createReservations>; now: () => number }, _optional: Pad = {},
): HostToolSessions['resolve'] {
  return ({ id, principal, workspaceId, runId }) => {
    const record = state.records.get(id);
    if (!record) return toolSessionRefusal();
    if (now() >= record.info.expiresAt) {
      void state.remove({ id }).catch(error => state.failures.push(error));
      return toolSessionRefusal();
    }
    if (!record.session || principal.id !== record.scope.principal.id || workspaceId !== record.scope.workspaceId || runId !== record.scope.runId) return toolSessionRefusal();
    return record.session;
  };
}

async function prepareSession(
  { record, state, deps, resolve }: { record: Reservation; state: ReturnType<typeof createReservations>; deps: HostToolSessionsRequired; resolve: HostToolSessions['resolve'] },
  { signal }: { signal?: AbortSignal } = {},
): Promise<HostToolSessionInfo> {
  try {
    const combined = AbortSignal.any([record.controller.signal, ...(signal ? [signal] : [])]);
    const prepared = await deps.prepare(record.scope, { signal: combined });
    if (combined.aborted || deps.now() >= record.info.expiresAt) {
      await prepared.release?.({});
      throw new Error('Tool grant preparation was released.');
    }
    record.release = prepared.release;
    record.session = bindSession({ record, prepared, resolve });
    return record.info;
  } catch (error) {
    await state.remove({ id: record.info.id });
    throw error;
  }
}

/** In-memory grants reuse host session authentication. Restart, expiry, run retirement and explicit revoke remove authority. */
export function createHostToolSessions(
  deps: HostToolSessionsRequired,
  { ttlMs = 60_000, maxSessions = 1000 }: { ttlMs?: number; maxSessions?: number } = {},
): HostToolSessions {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 300_000) throw new Error('Tool grant lifetime must be between 0 and 300000 ms.');
  if (!Number.isInteger(maxSessions) || maxSessions <= 0) throw new Error('Tool grant capacity must be a positive integer.');
  const state = createReservations(deps);
  const resolve = resolveSession({ state, now: deps.now });
  let closed = false;
  return {
    resolve,
    revoke: async args => { resolve(args); await state.remove({ id: args.id }); },
    revokeRun: async ({ workspaceId, runId }) => {
      const ids = [...state.records].filter(([, record]) => record.scope.workspaceId === workspaceId && record.scope.runId === runId).map(([id]) => id);
      await state.removeAll({ ids });
    },
    close: async () => { closed = true; await state.removeAll({ ids: [...state.records.keys()] }); },
    issue: async (scope, options = {}) => {
      if (closed || state.records.size >= maxSessions) throw new Error('Tool grant admission is closed or full.');
      const id = deps.mintId({});
      if (!id || state.records.has(id)) throw new Error('Tool grant id must be nonempty and unique.');
      const info = Object.freeze({ id, workspaceId: scope.workspaceId, runId: scope.runId, expiresAt: deps.now() + ttlMs });
      const principal = Object.freeze({ ...scope.principal, ...(scope.principal.roles ? { roles: Object.freeze([...scope.principal.roles]) } : {}) });
      const record: Reservation = { scope: { ...scope, principal }, info, controller: new AbortController(), timer: undefined, release: undefined };
      state.records.set(id, record);
      record.timer = deps.scheduler.every({ intervalMs: ttlMs, callback: () => {
        if (deps.now() >= info.expiresAt) void state.remove({ id }).catch(error => state.failures.push(error));
      } });
      return prepareSession({ record, state, deps, resolve }, options);
    },
  };
}
