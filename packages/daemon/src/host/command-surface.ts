import { randomUUID } from 'node:crypto';
import type { Actor, InvocationKey, Principal, ToolDescriptor } from '@jini-ai/core';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { McpHttpEndpoint } from '../agent-executor/contracts.js';
import type { DelegatedResultCorrelation } from '../delegated-result-correlation.js';
import { delegatedToolExecuteRoute, type DelegatedToolExecuteRequest, type DelegatedToolsHttpDeps, type DelegatedToolExecuteResponse } from '../http/delegated-tools.js';
import type { RunScopedCredentials } from '../run-credentials.js';
import type { RunToolViews } from './run-tools.js';

type ScopedCommand = Pick<DelegatedToolExecuteRequest, 'toolId' | 'input' | 'operationId' | 'requireReadOnly'> & {
  readonly signal?: AbortSignal;
  readonly invocation?: Omit<InvocationKey, 'tool'>;
};

export interface RunCommandSurfaceBinding {
  readonly runId: string;
  readonly actor: Actor;
  /** The same live run bearer used by the daemon callback. No host-wide credential is included. */
  readonly credential: string;
  readonly commands: readonly ToolDescriptor[];
  resultScope(): string;
  admit(call: { toolId: string }): boolean;
  dispatch(call: ScopedCommand): Promise<unknown>;
}

export type MountRunCommandSurface = (binding: RunCommandSurfaceBinding) => Promise<McpHttpEndpoint>;

type HostBindingDeps = {
  mount: MountRunCommandSurface;
  credentials: RunScopedCredentials;
  lifecycle: DelegatedToolsHttpDeps['lifecycle'];
  toolViews: Pick<RunToolViews<unknown>, 'get'>;
  principal: Principal;
  scope: string;
  reporter: ErrorReporter;
  correlation: DelegatedResultCorrelation | undefined;
};

function reportCommandFailure(reporter: ErrorReporter): DelegatedToolsHttpDeps['reportInternalError'] {
  return ({ report, logSource, message }) => {
    const requestId = recordFailureReference({
      error: report.error, operation: 'assistant-host.command-surface', step: logSource,
    }, { reporter });
    return { code: 'INTERNAL_ERROR', message, requestId };
  };
}

function projectCommandResult({ operation, result }: DelegatedToolExecuteResponse): unknown {
  // The dispatcher already resolved and redacted this outcome. Preserve a partial result and keep denials visible to MCP.
  if (operation !== undefined) return operation;
  if (result.status !== 'completed') return {
    isError: true, content: [{ type: 'text', text: JSON.stringify(result) }],
  };
  // The receipt is opaque. Keep the private inverse in the journal and outside MCP results.
  if (result.receiptId !== undefined) return { output: result.output, receiptId: result.receiptId };
  return result.output;
}

function bindInvocation(actor: Actor, invocation: ScopedCommand['invocation']): ScopedCommand['invocation'] {
  // A mount may keep legacy commands on the normal delegated path.
  if (invocation === undefined) return undefined;
  const { actor: caller, invocationId } = invocation;
  // Reject stale or misrouted bindings before any delegated events are emitted.
  if (caller.scope !== actor.scope || caller.principal !== actor.principal || caller.run !== actor.run || !invocationId) {
    throw new ClientFacingError({ apiError: { code: 'FORBIDDEN', message: 'Command invocation does not belong to this run.' } });
  }
  return { actor, invocationId };
}

/** Scope a command mount to the authenticated native launch. The delegated route owns validation and execution. */
export function prepareRunCommandSurface(deps: HostBindingDeps, _options = {}) {
  return async ({ runId }: { runId: string }): Promise<McpHttpEndpoint> => {
    const { credentials, principal, scope, toolViews } = deps;
    const actor = Object.freeze({ scope, principal: principal.id, run: runId });
    const credential = credentials.mint({ runId });
    const view = toolViews.get({ runId });
    if (!view) throw new Error('Run tool view is unavailable');
    const active = () => {
      const caller = credentials.resolveCaller({ token: credential });
      return caller?.runId === runId && caller.principalId === principal.id;
    };
    const requireLive = () => {
      // Paging and dispatch must both reject a retained binding after its run is retired.
      if (!active()) throw new ClientFacingError({ apiError: { code: 'UNAUTHORIZED', message: 'Run tool access has ended.' } });
    };
    const routeDeps: DelegatedToolsHttpDeps = {
      lifecycle: deps.lifecycle, toolRegistry: view.registry, toolExecutor: view.executor,
      resolvePrincipal: () => principal, reportInternalError: reportCommandFailure(deps.reporter),
      ...(deps.correlation ? { delegatedResultCorrelation: deps.correlation } : {}),
    };
    const commands = Object.freeze([...view.registry.list({})]);
    return deps.mount({
      runId, actor, credential, commands,
      resultScope: () => { requireLive(); return JSON.stringify([actor.scope, actor.principal, actor.run]); },
      admit: ({ toolId }) => active() && commands.some(command => command.id === toolId),
      dispatch: async ({ signal, toolId, input, operationId, requireReadOnly, invocation }) => {
        requireLive();
        const commandInvocation = bindInvocation(actor, invocation);
        // The mount cannot override the bound principal/run or select a caller's audit identity.
        const result = await delegatedToolExecuteRoute.handle({
          input: { runId, toolUseId: randomUUID(), toolId, input,
            ...(operationId === undefined ? {} : { operationId, allowPlainOperationResult: true }),
            ...(requireReadOnly ? { requireReadOnly: true } : {}) },
          deps: commandInvocation === undefined ? routeDeps : { ...routeDeps, commandInvocation },
        }, signal ? { signal } : {});
        if (!result.ok) throw new ClientFacingError({ apiError: result.error });
        return projectCommandResult(result.value);
      },
    });
  };
}
