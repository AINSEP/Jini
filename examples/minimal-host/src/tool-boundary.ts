import assert from 'node:assert/strict';
import { createToolRegistry } from '@jini-ai/core';
import {
  createToolExecutor, type ToolExecutionAuditRecord,
  type ToolExecutionPhase, type ToolExecutionResult, type ToolExecutionStatus,
} from '@jini-ai/daemon';

type Scenario = 'allowed' | 'denied' | 'confirmation-allowed' | 'confirmation-denied'
  | 'timed-out' | 'cancelled' | 'truncated';
type ExecutorFactory = typeof createToolExecutor;
interface PendingConfirmation {
  settled: boolean;
  handlerCalls: number;
  phases: readonly ToolExecutionPhase[];
}
export interface ToolBoundaryWitness {
  scenario: Scenario;
  result: ToolExecutionResult;
  audit: ToolExecutionAuditRecord;
  handlerCalls: number;
  aborted: boolean;
  pendingConfirmation?: PendingConfirmation;
}
export interface ToolBoundaryReport {
  marker: 'MINIMAL_HOST_TOOL_BOUNDARY_OK';
  witnesses: readonly ToolBoundaryWitness[];
}
interface Expectation {
  status: ToolExecutionStatus;
  calls: number;
  phases: readonly ToolExecutionPhase[];
  output?: string;
  truncated?: boolean;
}
const STARTED: readonly ToolExecutionPhase[] = ['requested', 'authorized', 'started'];
const EXPECTED: Record<Scenario, Expectation> = {
  allowed: { status: 'completed', calls: 1, phases: [...STARTED, 'completed'], output: 'minimal-host-input', truncated: false },
  denied: { status: 'denied', calls: 0, phases: ['requested', 'denied'] },
  'confirmation-allowed': { status: 'completed', calls: 1,
    phases: ['requested', 'authorized', 'confirmed', 'started', 'completed'], output: 'minimal-host-input', truncated: false },
  'confirmation-denied': { status: 'confirmation-denied', calls: 0, phases: ['requested', 'authorized', 'confirmation-denied'] },
  'timed-out': { status: 'timed-out', calls: 1, phases: [...STARTED, 'timed-out'] },
  cancelled: { status: 'cancelled', calls: 1, phases: [...STARTED, 'cancelled'] },
  truncated: { status: 'completed', calls: 1, phases: [...STARTED, 'completed'], output: 'é', truncated: true },
};
const SCENARIOS: readonly Scenario[] = [
  'allowed', 'denied', 'confirmation-allowed', 'confirmation-denied', 'timed-out', 'cancelled', 'truncated',
];

function deferred<T>(_required: Record<string, never>): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** The watchdog is separate from the engine timer: a lost abort must fail, never hang a packed job. */
async function withinDeadline<T>({ scenario, operation }: {
  scenario: Scenario; operation: (required: { signal: AbortSignal }) => Promise<T>;
}): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`minimal-host tool ${scenario}: execution did not settle within 5 seconds`));
      controller.abort();
    }, 5_000);
  });
  try {
    return await Promise.race([operation({ signal: controller.signal }), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Resolve on abort so the executor must classify even a normally resolving handler as interrupted. */
function waitForAbort({ signal, observed }: { signal: AbortSignal; observed: { aborted: boolean } }): Promise<string> {
  return new Promise(resolve => {
    const finish = () => { observed.aborted = true; resolve('handler settled after abort'); };
    if (signal.aborted) finish();
    else signal.addEventListener('abort', finish, { once: true });
  });
}

function createToolCase({ scenario, createExecutor }: { scenario: Scenario; createExecutor: ExecutorFactory }) {
  const registry = createToolRegistry({});
  const observed = { handlerCalls: 0, aborted: false, settled: false };
  const confirmation = deferred<string>({});
  const started = deferred<string>({});
  const principal = { id: 'minimal-host-principal' };
  const run = { id: `minimal-host-tool-${scenario}` };
  const toolId = `minimal.${scenario}`;
  registry.register({
    descriptor: { id: toolId,
      ...(scenario.startsWith('confirmation-') ? { requiresConfirmation: true } : {}),
      ...(scenario === 'timed-out' ? { timeoutMs: 20 } : {}),
      // Five bytes cut the emoji after its third byte; no replacement glyph may escape.
      ...(scenario === 'truncated' ? { maxOutputBytes: 5 } : {}) },
    policy: { authorize: () => scenario === 'denied' ? 'deny' : 'allow' },
    handler: async ({ executionId, signal, input }) => {
      observed.handlerCalls++;
      started.resolve(executionId);
      if (scenario === 'timed-out' || scenario === 'cancelled') return waitForAbort({ signal, observed });
      return input;
    },
  });
  const executor = createExecutor({ registry }, { delegate: {
    // Bare undefined parks confirmation. An async callback resolving undefined would deny it.
    onConfirm: ({ executionId }) => { confirmation.resolve(executionId); },
  } });
  return { executor, observed, confirmation, started, principal, run, toolId };
}
type ToolCase = ReturnType<typeof createToolCase>;

function auditFor({ context, scenario, executionId, phases }: {
  context: ToolCase; scenario: Scenario; executionId: string; phases: readonly ToolExecutionPhase[];
}): ToolExecutionAuditRecord {
  const audit = context.executor.getAuditRecord({ executionId });
  const label = `minimal-host tool ${scenario}`;
  assert.ok(audit, `${label}: audit record is missing`);
  assert.notEqual(executionId, '', `${label}: execution id is empty`);
  assert.equal(audit.executionId, executionId, `${label}: audit execution does not match`);
  assert.equal(audit.principalId, context.principal.id, `${label}: audit principal does not match`);
  assert.equal(audit.runId, context.run.id, `${label}: audit run does not match`);
  assert.equal(audit.toolId, context.toolId, `${label}: audit tool does not match`);
  assert.deepEqual(audit.events.map(event => event.phase), phases, `${label}: audit transitions do not match`);
  assert.ok(audit.events.every(event => Number.isFinite(event.at)), `${label}: audit timestamp is missing`);
  return audit;
}

/** Fail immediately if execution settles before reaching the gate we intend to exercise. */
async function waitForGate({ ready, result, scenario }: {
  ready: Promise<string>; result: Promise<ToolExecutionResult>; scenario: Scenario;
}): Promise<string> {
  return Promise.race([ready, result.then(() => {
    throw new Error(`minimal-host tool ${scenario}: execution settled before its expected gate`);
  })]);
}

async function resumeCase({ context, scenario, result }: {
  context: ToolCase; scenario: Scenario; result: Promise<ToolExecutionResult>;
}): Promise<PendingConfirmation> {
  const executionId = await waitForGate({ ready: context.confirmation.promise, result, scenario });
  const audit = auditFor({ context, scenario, executionId, phases: ['requested', 'authorized'] });
  const pending = { settled: context.observed.settled, handlerCalls: context.observed.handlerCalls,
    phases: audit.events.map(event => event.phase) };
  assert.deepEqual(pending, { settled: false, handlerCalls: 0, phases: ['requested', 'authorized'] },
    `minimal-host tool ${scenario}: handler ran before confirmation`);
  context.executor.resumeConfirmation({ executionId, decision: scenario === 'confirmation-allowed' ? 'confirm' : 'deny' });
  return pending;
}

function verifyResult({ context, scenario, result }: {
  context: ToolCase; scenario: Scenario; result: ToolExecutionResult;
}): ToolExecutionAuditRecord {
  const expected = EXPECTED[scenario];
  const label = `minimal-host tool ${scenario}`;
  assert.equal(result.status, expected.status, `${label}: execution status does not match`);
  assert.equal(result.output, expected.output, `${label}: tool output does not match`);
  assert.equal(result.truncated, expected.truncated, `${label}: truncation flag does not match`);
  assert.equal(context.observed.handlerCalls, expected.calls, `${label}: handler call count does not match`);
  assert.equal(context.observed.aborted, scenario === 'timed-out' || scenario === 'cancelled', `${label}: handler abort does not match`);
  return auditFor({ context, scenario, executionId: result.executionId, phases: expected.phases });
}

async function runCase({ scenario, createExecutor }: { scenario: Scenario; createExecutor: ExecutorFactory }): Promise<ToolBoundaryWitness> {
  const context = createToolCase({ scenario, createExecutor });
  return withinDeadline({ scenario, operation: async ({ signal }) => {
    const resultPromise = context.executor.execute({ principal: context.principal, run: context.run,
      toolId: context.toolId, input: scenario === 'truncated' ? 'é🙂tail' : 'minimal-host-input' }, { signal })
      .then(result => { context.observed.settled = true; return result; });
    const pendingConfirmation = scenario.startsWith('confirmation-')
      ? await resumeCase({ context, scenario, result: resultPromise }) : undefined;
    if (scenario === 'cancelled') {
      const executionId = await waitForGate({ ready: context.started.promise, result: resultPromise, scenario });
      context.executor.cancel({ executionId });
    }
    const result = await resultPromise;
    const audit = verifyResult({ context, scenario, result });
    return { scenario, result, audit, handlerCalls: context.observed.handlerCalls, aborted: context.observed.aborted,
      ...(pendingConfirmation ? { pendingConfirmation } : {}) };
  } });
}

/** Direct public API proof: no listener, transport, vendor CLI or provider account participates. */
export async function runToolBoundaryCanary(_required: Record<string, never>, {
  createExecutor = createToolExecutor,
}: { createExecutor?: ExecutorFactory } = {}): Promise<ToolBoundaryReport> {
  const witnesses: ToolBoundaryWitness[] = [];
  for (const scenario of SCENARIOS) witnesses.push(await runCase({ scenario, createExecutor }));
  assert.equal(new Set(witnesses.map(item => item.result.executionId)).size, SCENARIOS.length,
    'minimal-host tool boundary: execution ids were reused');
  return { marker: 'MINIMAL_HOST_TOOL_BOUNDARY_OK', witnesses };
}
