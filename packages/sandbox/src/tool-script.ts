import type { QuickJSContext, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from 'quickjs-emscripten';

/** JSON messages cross the isolate one at a time. Guest code receives no host function handles. */
export interface ScriptToolCall {
  readonly toolId: string;
  readonly input: Record<string, unknown>;
}

export class ToolScriptError extends Error {
  override readonly name = 'ToolScriptError';
}

const MAX_SOURCE_BYTES = 16_384;
const MAX_MESSAGE_BYTES = 65_536;
const MAX_CALLS = 12;
const GUEST_CPU_MS = 200;

/** The generator is compiled in the guest's global scope so it cannot access this closure. */
const DRIVER = `(source, input) => {
  const stringify = JSON.stringify;
  const parse = JSON.parse;
  const Generator = (function* () {}).constructor;
  const iterator = new Generator('input', source)(parse(input));
  const next = iterator.next.bind(iterator);
  return (previous) => {
    const step = next(parse(previous));
    return stringify([step.done, step.value]);
  };
}`;

function guestValue(result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle {
  if (result.error) {
    // Guest errors can include private tool output or source, so never copy their contents.
    result.error.dispose();
    throw new ToolScriptError('The script could not run within the sandbox.');
  }
  return result.value;
}

function checkedSize(text: string, max: number): string {
  if (Buffer.byteLength(text) > max) throw new ToolScriptError('A script message exceeds its size limit.');
  return text;
}

function jsonMessage(value: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(value ?? null);
  } catch (error) {
    // Preserve a diagnostic category without retaining a host value or an exception from its serializer.
    const cause = error instanceof TypeError ? 'UNSERIALIZABLE_TOOL_OUTPUT' : 'TOOL_OUTPUT_SERIALIZER_FAILED';
    throw new ToolScriptError('A tool returned a value that the script cannot read.', { cause });
  }
  // JSON.stringify may return undefined for an unsupported top-level value.
  if (text === undefined) throw new ToolScriptError('A tool returned a value that the script cannot read.');
  return checkedSize(text, MAX_MESSAGE_BYTES);
}

function nextScriptStep(vm: QuickJSContext, next: QuickJSHandle, previous: string): unknown {
  const packet = vm.newString(previous).consume(argument =>
    guestValue(vm.callFunction(next, vm.undefined, argument)).consume(result =>
      checkedSize(vm.getString(result), MAX_MESSAGE_BYTES)));
  try {
    return JSON.parse(packet) as unknown;
  } catch {
    // Parser errors may quote portions of the guest message.
    throw new ToolScriptError('The script produced an invalid step.');
  }
}

function isInputObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function callFrom(value: unknown): ScriptToolCall {
  const invalidCall = () => new ToolScriptError('Yield [toolId, input] with a JSON object for the input.');
  if (!Array.isArray(value) || value.length !== 2) throw invalidCall();
  const [toolId, input] = value as [unknown, unknown];
  if (typeof toolId !== 'string' || !isInputObject(input)) throw invalidCall();
  return { toolId, input };
}

type ScriptInvocation = {
  readonly invoke: (call: ScriptToolCall) => Promise<unknown>;
  readonly signal: AbortSignal;
  readonly source: string;
  readonly input?: unknown;
};

async function runSteps(vm: QuickJSContext, next: QuickJSHandle, { invoke, signal }: ScriptInvocation, budget: ReturnType<typeof configureRuntime>): Promise<unknown> {
  let previous = 'null';
  for (let calls = 0; calls <= MAX_CALLS; calls++) {
    signal.throwIfAborted();
    const step = budget(() => nextScriptStep(vm, next, previous));
    // Validate the message even though the driver generated it: guest code can change built-ins.
    if (!Array.isArray(step) || typeof step[0] !== 'boolean') throw new ToolScriptError('The script produced an invalid step.');
    if (step[0]) return step[1];
    if (calls === MAX_CALLS) break;
    signal.throwIfAborted();
    previous = jsonMessage(await invoke(callFrom(step[1])));
  }
  throw new ToolScriptError('The script exceeded its tool call limit.');
}

/** `broken` marks an engine fault, after which no handle of that runtime can safely be released. */
type Engine = { broken: boolean };

function configureRuntime(runtime: QuickJSRuntime, signal: AbortSignal, engine: Engine) {
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  let remaining = GUEST_CPU_MS;
  let deadline = 0;
  runtime.setInterruptHandler(() => signal.aborted || performance.now() > deadline);
  return <T>(work: () => T): T => {
    const start = performance.now();
    deadline = start + remaining;
    try {
      if (remaining <= 0) throw new ToolScriptError('The script exceeded its compute limit.');
      return work();
    } catch (error) {
      if (error instanceof ToolScriptError) throw error;
      // Deep guest recursion can exhaust the native stack before QuickJS reaches its own limit.
      engine.broken = true;
      throw new ToolScriptError('The script used too much stack. Reduce recursion or data nesting.', { cause: error });
    } finally {
      // Count guest work only. Tool latency does not spend the guest's compute budget.
      remaining -= performance.now() - start;
    }
  };
}

async function runInContext(vm: QuickJSContext, budget: ReturnType<typeof configureRuntime>, invocation: ScriptInvocation, engine: Engine): Promise<unknown> {
  const driver = budget(() => guestValue(vm.evalCode(DRIVER, 'driver.js', { type: 'global' })));
  const next = driver.consume(handle => vm.newString(invocation.source).consume(source =>
    vm.newString(jsonMessage(invocation.input)).consume(input =>
      budget(() => guestValue(vm.callFunction(handle, vm.undefined, source, input))))));
  try {
    return await runSteps(vm, next, invocation, budget);
  } finally {
    if (!engine.broken) next.dispose();
  }
}

let shared: Promise<QuickJSWASMModule> | undefined;

/** One WebAssembly module serves every run until an engine fault leaves its stack unusable. */
function loadQuickJs(): Promise<QuickJSWASMModule> {
  shared ??= import('quickjs-emscripten').then(({ newQuickJSWASMModule }) => newQuickJSWASMModule()).catch(error => {
    shared = undefined;
    throw error;
  });
  return shared;
}

/** Run one generator body in a fresh QuickJS WebAssembly runtime. Child failures stop the script. */
export async function runToolScript(required: ScriptInvocation, _optional: Record<string, never> = {}): Promise<unknown> {
  checkedSize(required.source, MAX_SOURCE_BYTES);
  required.signal.throwIfAborted();
  const loading = loadQuickJs();
  const module = await loading;
  required.signal.throwIfAborted();
  const engine: Engine = { broken: false };
  const runtime = module.newRuntime();
  try {
    const budget = configureRuntime(runtime, required.signal, engine);
    const vm = runtime.newContext();
    try {
      return await runInContext(vm, budget, required, engine);
    } finally {
      if (!engine.broken) vm.dispose();
    }
  } finally {
    if (!engine.broken) runtime.dispose();
    // Drop the faulted module whole, unless a concurrent run has already replaced it.
    else if (shared === loading) shared = undefined;
  }
}
