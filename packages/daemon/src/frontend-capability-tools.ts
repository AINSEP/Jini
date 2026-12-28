import { frontendCallIds } from './frontend-call-ids.js';
/**
 * @module frontend-capability-tools
 *
 * The half of frontend control that makes it *reachable*. `FrontendSessionRegistry` can route a
 * call to the surface bound to a run, but a registry is not something an agent can call — only a
 * registered tool is. This module projects a frontend's capability manifest into
 * `{descriptor, handler, policy}` triples a host registers into the same `ToolRegistry` its
 * server-side tools live in.
 *
 * That projection is the entire point, and it is deliberately the ONLY door. Each handler is
 * invoked by `ToolExecutor` *after* authorization, confirmation, timeout, cancellation, output
 * truncation and audit have already run, and its whole body is "route this call and await the
 * answer". A route that called `registry.invoke` directly would reach the same tab having skipped
 * every one of those, which is precisely the second, weaker execution path this layering exists to
 * prevent. There is no reason to add one: anything that can execute a tool can execute these.
 *
 * **Typed structurally, not against the frontend packages.** A capability spec here is anything
 * with an `id` and a `description` — `@jini-ai/agentic`'s `CapabilityDef` satisfies it without
 * knowing this module exists. Importing that type would point a server package at the browser
 * vocabulary and invert the one-way edge the engine's layering depends on; the same reasoning as
 * `@jini-ai/core`'s `RunRef`.
 *
 * **Every surface invocation carries a timeout by default.** A surface that never answers — a
 * backgrounded tab, a closed laptop, a tab killed between the call and the reply — is the normal
 * case here, not the exotic one, and `FrontendSessionRegistry.invoke` only rejects when its
 * caller's signal aborts. Without a `timeoutMs` on the descriptor that signal never fires and the
 * run waits forever, so the default is applied rather than left to each host to remember.
 */
import { ToolInputError, type ToolExecutionOptions, type ToolHandler, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { toolMetadata } from '@jini-ai/core/tool-metadata/frontend-control';
import { requireInputRecord } from '@jini-ai/core/registration-kit';
import type { JsonValue } from '@jini-ai/protocol';
import { nestedToolFailureEvidence } from './tool-executor-handler.js';
import type { FrontendSessionRegistry } from './frontend-session-registry.js';

/**
 * A host's off switch for frontend capabilities: pass it as `policy` and every call is denied.
 *
 * It is not the default. A registered capability is allowed unless the host says otherwise; the
 * call still reaches only the surface bound to its run, and a capability that declares
 * `requiresConfirmation` or `requiresFrontendApproval` still asks a person first.
 */
export const denyAllFrontendCapabilityPolicy: ToolPolicy = {
  authorize: () => 'deny',
};

const allowFrontendCapabilityPolicy: ToolPolicy = {
  authorize: () => 'allow',
};

/**
 * How long a handler waits for the surface before `ToolExecutor` aborts it and reports
 * `'timed-out'`. Generous enough for a slow render or a busy main thread, short enough that a tab
 * that is never coming back fails the tool call rather than the whole run.
 */
export const DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS = 30_000;

/**
 * The minimum a manifest entry must describe. Structural on purpose — see the module doc.
 *
 * Every field here exists on `@jini-ai/agentic`'s `CapabilityDef`, so a manifest satisfies this
 * without conversion. The first version of this type accepted only `id`, `description`, and
 * `requiresConfirmation` and silently dropped the rest, which made the projection **lossy**: a
 * registered capability could no longer say what arguments it took or how dangerous it was, so
 * nothing downstream could describe it to an agent or reason about it. Discovery cannot be correct
 * on top of a projection that has already thrown the answer away.
 */
export interface FrontendCapabilitySpec {
  readonly id: string;
  readonly description: string;
  /** Surfaced on the descriptor so `ToolExecutor`'s confirmation gate enforces it. */
  readonly requiresConfirmation?: boolean;
  /** Protected page calls require a browser that supplies the human dialog channel. */
  readonly requiresFrontendApproval?: boolean;
  /** Carried onto `ToolDescriptor.inputSchema` so a discovery surface can state the arguments. */
  readonly inputSchema?: unknown;
  /** Model-visible example and guidance from the same manifest as the schema. */
  readonly inputExample?: Readonly<Record<string, JsonValue>>;
  readonly usageNotes?: string;
}

/**
 * Deliberately NOT projected yet: `CapabilityDef`'s `risk` and `surface`.
 *
 * They belong on whatever a discovery surface returns — `risk` labels how dangerous a capability
 * is, and `surface` says whether "no frontend is bound" is a temporary condition or a permanent
 * refusal, which decides whether a caller should wait or give up. But nothing reads them until
 * that surface exists, and a public type carrying fields no code consumes is indistinguishable
 * from one carrying fields whose consumer was deleted. They graduate here when the catalog that
 * needs them lands, together with the decision about whether they belong on `ToolDescriptor` (and
 * so on `ToolRegistry.list()`) or are joined from the host's manifest.
 *
 * A host still loses nothing today: a `CapabilityDef` satisfies {@link FrontendCapabilitySpec}
 * structurally with those fields intact on the value it already holds.
 */

export interface CreateFrontendCapabilityRegistrationsOptions {
  readonly registry: FrontendSessionRegistry;
  /** The capabilities to expose. Ids become tool ids verbatim, so an agent names `page.click`. */
  readonly capabilities: readonly FrontendCapabilitySpec[];
  /** Defaults to allowing every call; {@link denyAllFrontendCapabilityPolicy} switches the capabilities off. */
  readonly policy?: ToolPolicy;
  /** Passed through to every descriptor. Frontend output is untrusted text; a host that reads it back into a prompt should bound it. */
  readonly maxOutputBytes?: number;
  /** @default DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS */
  readonly timeoutMs?: number;
  /** Opt in to a confirmation card before a relayed tool changes the agent, model, or reasoning for the
   * next message. Defaults to false; a capability that declares `requiresConfirmation` is still gated. */
  readonly requireAgentSelectionConfirmation?: boolean;
  /** Most steps one `page.batch` call may carry. Unrestricted by default. */
  readonly maxBatchSteps?: number;
}

/**
 * Normalizes a tool's `unknown` input into the record `FrontendSessionRegistry.invoke` takes.
 *
 * A missing input is `{}` — several capabilities legitimately take no arguments, and forcing a
 * caller to send an empty object to use them would be noise. Anything else non-object is a caller
 * error reported by name, not silently coerced into `{}`, which would turn "you sent a string"
 * into the much more confusing "the capability says a required field is missing".
 */
function toCapabilityInput(capabilityId: string, input: unknown): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(
      `${capabilityId}: input must be a JSON object, received ${Array.isArray(input) ? 'array' : typeof input}`,
    );
  }
  return input as Record<string, unknown>;
}

const PAGE_BATCH_ID = 'page.batch';

type PageBatchStepResult =
  | { index: number; toolId: string; ok: true; result: unknown }
  | { index: number; toolId?: string; ok: false; error: string; result?: unknown };

/** Check the batch before resolving the nested executor, even for trusted callers. */
function preparePageBatch({ input, options, maxSteps }: { input: unknown; options: ToolExecutionOptions | undefined; maxSteps: number | undefined }) {
  const { steps } = requireInputRecord({ input });
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > (maxSteps ?? steps.length)) {
    throw new ToolInputError({ message: maxSteps === undefined ? 'Expected at least 1 page step.' : `Expected 1 to ${maxSteps} page steps.` });
  }
  const invoke = options?.invokeTool;
  if (!invoke) throw new Error('Page batching is unavailable here. Run each page step separately.');
  return { steps: steps as unknown[], invoke };
}

/** No step may dispatch outside the set of page tools admitted by this manifest. */
function readPageBatchStep({ value, allowed }: { value: unknown; allowed: ReadonlySet<string> }) {
  const step = { value };
  if (!isNonArrayRecord(step) || typeof step.value.toolId !== 'string' || !allowed.has(step.value.toolId)) return undefined;
  const { toolId, input = {} } = step.value;
  return { toolId, input };
}

/** A reported failure stops the batch but retains the original child result as evidence. */
function pageBatchStepResult({ index, toolId, result }: { index: number; toolId: string; result: unknown }): PageBatchStepResult {
  const output = { value: result };
  if (isNonArrayRecord(output)) {
    const reported = output.value.isError === true || output.value.ok === false;
    if (reported || (toolId === 'page.wait_for' && output.value.status === 'timed_out')) {
      return { index, toolId, ok: false, error: 'The page step reported a failure.', result };
    }
  }
  return { index, toolId, ok: true, result };
}

function pageBatchStepError({ index, toolId, error, signal }: { index: number; toolId: string; error: unknown; signal: AbortSignal }): PageBatchStepResult {
  if (signal.aborted) throw error;
  return { index, toolId, ok: false, error: nestedToolFailureEvidence({ err: error }) ?? 'The page step failed.' };
}

/** Await each child in order so its own approval, timeout and result settle before the next step. */
function createPageBatchHandler(allowed: ReadonlySet<string>, maxSteps: number | undefined): ToolHandler {
  return async (ctx, options) => {
    const { steps, invoke } = preparePageBatch({ input: ctx.input, options, maxSteps });
    const results: PageBatchStepResult[] = [];
    for (const [index, value] of steps.entries()) {
      ctx.signal.throwIfAborted();
      const step = readPageBatchStep({ value, allowed });
      let evidence: PageBatchStepResult;
      if (step === undefined) {
        evidence = { index, ok: false, error: 'Step must name an available page tool.' };
      } else {
        try {
          const result = await invoke(step);
          ctx.signal.throwIfAborted();
          evidence = pageBatchStepResult({ index, toolId: step.toolId, result });
        } catch (error) {
          evidence = pageBatchStepError({ index, toolId: step.toolId, error, signal: ctx.signal });
        }
      }
      results.push(evidence);
      if (!evidence.ok) break;
    }
    // `batch` is the shared marker every surface reads to flag a failed batch; without it a failed step shows as done.
    return { batch: true, complete: results.length === steps.length && results.every(result => result.ok), total: steps.length, results };
  };
}

/** The batch never calls a surface itself. Each child uses its existing policy and approval path. */
function pageBatchRegistration({ capabilities, policy, maxOutputBytes, maxSteps }: {
  capabilities: readonly FrontendCapabilitySpec[]; policy: ToolPolicy; maxOutputBytes?: number; maxSteps?: number;
}): ToolRegistration {
  const ids = capabilities.map(({ id }) => id);
  const allowed = new Set(ids);
  const sample = capabilities.find(({ inputExample }) => inputExample !== undefined);
  return {
    descriptor: {
      id: PAGE_BATCH_ID,
      purpose: 'Run registered page.* tool steps in sequence, stopping on the first failure.',
      description: `Run a sequence of one or more registered page.* tool steps in order through the delegated tool executor, stopping on the first failed step.
Use when: You already know the exact sequence of page actions (such as filling fields and clicking a button) and do not need to inspect intermediate results to choose the next step.
Don't use when: A later step depends on reading or deciding from an earlier step's output — call the individual page.* tools separately instead (for example via execute_delegated_tool).
Arguments: Required steps array of one or more objects, each with required toolId (one of the manifest's registered page.* tool IDs, excluding page.batch and page.approval) and optional input object (defaults to {}) matching that step's own schema.
Returns: { batch: true, complete, total, results } where complete is true only if every step succeeded, total is steps.length, and each entry in results is { index, toolId, ok: true, result } or { index, toolId?, ok: false, error, result? } (stopping at the first ok: false, including page.wait_for returning status: 'timed_out' or a child result containing isError: true or ok: false).
Side effects: Classified as a write (readOnly: false); executes each child page.* step against the bound browser tab under that child's own policy, timeout, and approval prompt (page.batch adds no second confirmation prompt).
Fails when: Input is not an object or steps is empty or exceeds a host step limit (ToolInputError), nested tool invocation is unavailable ('Page batching is unavailable here. Run each page step separately.'), a host policy denies execution, or the run's AbortSignal fires mid-batch; individual step errors stop the batch and return complete: false in results.
Keywords: batch page actions, run browser steps, automate form sequence. Examples: "Fill in these page fields and submit them in one sequence." / "Run these browser clicks and waits in order."`,
      readOnly: false,
      // Approval applies to the individual steps, so the wrapper adds no second prompt.
      requiresConfirmation: false,
      // Each child owns its existing timeout. A second timer here would expire during its approval.
      ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
      ...(sample?.inputExample === undefined ? {} : {
        inputExample: { steps: [{ toolId: sample.id, input: sample.inputExample }] },
        usageNotes: 'Use the registered tool ID and each step’s own argument shape.',
      }),
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['steps'],
        properties: { steps: {
          type: 'array', minItems: 1, ...(maxSteps === undefined ? {} : { maxItems: maxSteps }),
          items: {
            type: 'object', additionalProperties: false, required: ['toolId'],
            properties: { toolId: { type: 'string', enum: [...ids] }, input: { type: 'object' } },
          },
        } },
      },
    },
    policy,
    handler: createPageBatchHandler(allowed, maxSteps),
  };
}

/** An explicitly protected capability always keeps its gate. The host setting can only add one to
 * agent selection, which otherwise runs without a card. */
function capabilityConfirmation(capability: FrontendCapabilitySpec, requireAgentSelectionConfirmation: boolean) {
  if (capability.id === 'chat.select_agent') {
    return {
      requiresConfirmation: capability.requiresConfirmation === true || requireAgentSelectionConfirmation,
      metadata: toolMetadata['chat.select_agent'],
    };
  }
  return capability.requiresConfirmation === undefined ? {} : { requiresConfirmation: capability.requiresConfirmation };
}

/**
 * Builds one `ToolRegistration` per capability, each routing through `registry.invoke` on the
 * calling run's bound surface. Adds one server-side batch coordinator when page tools are present.
 *
 * @param options - The registry to route through, the manifest to expose, and the gate to apply.
 * @returns Registrations in manifest order, ready to hand to a `ToolRegistry` (or to
 * `@jini-ai/server`'s `toolRegistrations` config option).
 * @throws Never. A duplicate id is reported by `ToolRegistry.register` at registration time,
 * naming the id — this function does not pre-empt that with a second, differently-worded error.
 *
 * @complexity O(n) in `capabilities`; each handler is O(1) plus the round trip to the surface.
 */
export function createFrontendCapabilityRegistrations(requiredArgs: Pick<CreateFrontendCapabilityRegistrationsOptions, "registry" | "capabilities">, optionalArgs: Pick<CreateFrontendCapabilityRegistrationsOptions, "policy" | "timeoutMs" | "maxOutputBytes" | "maxBatchSteps" | "requireAgentSelectionConfirmation"> = {}
): readonly ToolRegistration[] {
  const options: CreateFrontendCapabilityRegistrationsOptions = { ...requiredArgs, ...optionalArgs };
  const {
    registry,
    capabilities,
    policy = allowFrontendCapabilityPolicy,
    maxOutputBytes,
    timeoutMs = DEFAULT_FRONTEND_CAPABILITY_TIMEOUT_MS,
    maxBatchSteps,
    requireAgentSelectionConfirmation = false,
  } = options;

  const registrations = capabilities.map<ToolRegistration>((capability) => ({
    descriptor: {
      id: capability.id,
      description: capability.description,
      timeoutMs,
      ...capabilityConfirmation(capability, requireAgentSelectionConfirmation),
      // Absent rather than `undefined`: a descriptor that *has* an `inputSchema` key holding
      // `undefined` is indistinguishable from one describing a schemaless tool once serialized,
      // and a catalog would render "takes no arguments" for a capability that takes several.
      ...(capability.inputSchema !== undefined ? { inputSchema: capability.inputSchema } : {}),
      ...(capability.inputExample !== undefined ? { inputExample: capability.inputExample } : {}),
      ...(capability.usageNotes !== undefined ? { usageNotes: capability.usageNotes } : {}),
      ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
    },
    policy,
    // `ctx.signal` is `ToolExecutor`'s own timeout/cancel signal, so the descriptor's `timeoutMs`
    // and a cancelled run both reach the pending invocation without this module owning a timer.
    handler: async (ctx, options) => {
      // page.approval advertises the bound tab's human dialog, not an executable tool.
      const session = capability.requiresFrontendApproval ? registry.sessionFor({ runId: ctx.run.id }) : undefined;
      if (session && !session.capabilities.includes('page.approval')) {
        throw new Error('Attached frontend has no page approval dialog; reload the page.');
      }
      return registry.invoke(
        { runId: ctx.run.id, capabilityId: capability.id, input: toCapabilityInput(capability.id, ctx.input) },
        { signal: ctx.signal, toolCallId: frontendCallIds.get(ctx.run) ?? ctx.executionId, ...(options?.onApprovalStateChange ? { onApprovalStateChange: options.onApprovalStateChange } : {}) },
      );
    },
  }));
  const batchCapabilities = capabilities.filter(({ id }) => id.startsWith('page.') && id !== PAGE_BATCH_ID && id !== 'page.approval');
  if (batchCapabilities.length && !capabilities.some(capability => capability.id === PAGE_BATCH_ID)) {
    registrations.push(pageBatchRegistration({ capabilities: batchCapabilities, policy, ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }),
      ...(maxBatchSteps === undefined ? {} : { maxSteps: maxBatchSteps }) }));
  }
  return registrations;
}
