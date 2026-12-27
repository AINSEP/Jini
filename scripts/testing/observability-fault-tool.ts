/** Development host composition only. This source is outside every published package. */
import { randomBytes } from 'node:crypto';
import { requireInputRecord, ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import type { ErrorReport, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { ObservabilityReader } from '@jini-ai/core/contracts/observability-module';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';

const origins = {
  tool_throw: 'ai',
  model_stream_cut: 'ai',
  launch_failure: 'server',
  child_crash: 'server',
  database_full: 'server',
  export_down: 'server',
  browser_error: 'page',
  slow_call: 'server',
} as const;

export type DevelopmentFault = keyof typeof origins;
export type DevelopmentFaultInput = { signal: AbortSignal; report: (error: unknown) => ReturnType<ObservabilityPort['reportError']> };

/** Each adapter exercises an isolated fixture and reports at the boundary that sees the fault.
 * The reporter carries the same correlation and local-only marker as the saved-error self-test. */
export type DevelopmentFaultPort = Readonly<Partial<Record<DevelopmentFault, (input: DevelopmentFaultInput) => Promise<void>>>>;

interface Dependencies {
  faults: DevelopmentFaultPort;
  authorize: ToolPolicy['authorize'];
  reportError: ObservabilityPort['reportError'];
  readError: NonNullable<ObservabilityReader['readError']>;
}

function faultOf(input: unknown): DevelopmentFault {
  const record = requireInputRecord({ input });
  const kind = record.kind;
  // Pass only a fixed scenario name to fixture code.
  if (Object.keys(record).length !== 1 || typeof kind !== 'string' || !Object.hasOwn(origins, kind)) {
    throw new ToolInputError({ message: 'Choose one supported development fault.' });
  }
  return kind as DevelopmentFault;
}

function localReport(deps: Dependencies, kind: DevelopmentFault, errorId: string, error: unknown) {
  const context: ErrorReport['context'] = {
    operation: `observability.fault.${kind}`, origin: origins[kind], incidentId: errorId, selfTest: true,
    level: kind === 'slow_call' ? 'warning' : 'error',
  };
  return deps.reportError({ error, context });
}

function runFault(deps: Dependencies): ToolRegistration['handler'] {
  return async ({ input, signal }) => {
    const kind = faultOf(input);
    const run = deps.faults[kind];
    // Discovery and invocation both account for hosts that only have some fixtures.
    if (!run) throw new ToolInputError({ message: 'This development host has no fixture for that fault.' });
    signal.throwIfAborted();
    const errorId = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
    await run({ signal, report: error => localReport(deps, kind, errorId, error) });
    signal.throwIfAborted();
    const { row } = await deps.readError({ errorId });
    return { kind, errorId, saved: row?.errorId === errorId };
  };
}

/** Add the returned registration to a development host's ordinary authorized tool registry.
 * Supply a local store port and reader and only fixtures belonging to that host. */
export function buildDevelopmentFaultTools(deps: Dependencies): ToolRegistration[] {
  const kinds = Object.keys(origins).filter(kind => deps.faults[kind as DevelopmentFault] !== undefined);
  // Hosts with no fixtures have no callable or discoverable tool.
  if (kinds.length === 0) return [];
  return [{
    descriptor: {
      id: 'observability_inject_development_fault',
      description: 'Exercise an isolated development fault and check for its local self-test record.',
      inputSchema: { type: 'object', properties: { kind: { enum: kinds } }, required: ['kind'], additionalProperties: false },
      sideEffects: 'mutates-durable-state',
      requiresConfirmation: true,
      timeoutMs: 10_000,
    },
    policy: { authorize: deps.authorize },
    handler: runFault(deps),
  }];
}
