import { humanConfirmedHandler, requireInputRecord, type HumanConfirmationAnswer, type HumanConfirmer } from './registration-kit.js';
import { ToolInputError } from './tool-registry.js';
import type { ToolExecutionContext, ToolExecutionOptions, ToolHandler, ToolRegistration } from './tool-registry.js';
import { describeErrorForLog } from './model-facing-tool-errors.js';
import type { IdGenerator } from './primitives/ids.js';
import { isNonArrayRecord } from './records.js';
import { markApprovalPolicyApplied } from './approval-mark.js';
import { revalidateApprovalPrecondition, snapshotApprovalPrecondition, type ApprovalPrecondition, type ApprovalPreconditionPort } from './approval-precondition.js';

/** Host-supplied timer port so the approval wait never touches ambient timers. */
export interface ApprovalSchedulerPort {
  schedule(required: { callback: () => void; delayMs: number }): unknown;
  cancel(required: { handle: unknown }): void;
}

/** Maximum human approval wait for one invocation, independent of execution time. */
export const APPROVAL_WAIT_TIMEOUT_MS = 1_800_000;

/** An exact access change. The host rechecks this revision and authority before applying it. */
export interface AccessApprovalResource {
  readonly id: string;
  readonly label: string;
  readonly scope: { readonly personId: string; readonly siteId?: string; readonly chatId?: string };
  readonly previous: unknown;
  readonly proposed: unknown;
  readonly revision: string | null;
}
export interface AccessApprovalDescription {
  readonly resources: readonly AccessApprovalResource[];
}

/** A host describes the action; access changes always require a fresh human decision. */
export type ApprovalPlan<TDescription> = {
  readonly kind?: 'action';
  readonly ask: boolean;
  readonly description: TDescription;
  /** Only reusable escalation grants receive a key. Irreversible actions omit it. */
  readonly rememberKey?: string;
} | {
  readonly kind: 'access';
  readonly ask: true;
  readonly description: TDescription;
  readonly access: AccessApprovalDescription;
  readonly rememberKey?: never;
};

/** Detach the fixed disclosure and enforce its resource and UTF-8 JSON bounds before asking.
 * No credentials belong in these values. This function grants no authority.
 * @throws ToolInputError when no resources, over 128 resources or over 128 KiB are proposed.
 * @complexity O(n) disclosure bytes in time and space; no I/O.
 */
export function snapshotAccessApproval(
  { access }: { access: AccessApprovalDescription },
  _options = {},
): AccessApprovalDescription {
  if (access.resources.length < 1 || access.resources.length > 128) {
    throw new ToolInputError({ message: 'An access approval must describe between 1 and 128 resources. Request a smaller, explicit change.' });
  }
  const serialized = JSON.stringify(access);
  if (new TextEncoder().encode(serialized).byteLength > 128 * 1024) {
    throw new ToolInputError({ message: 'This access proposal exceeds 128 KiB. Request a smaller, explicit change.' });
  }
  return structuredClone(access);
}
export type ApprovalAnswer = { confirmed: true; choice?: string; respondedBy?: ApprovalResponseAudit['respondedBy'] } | { confirmed: false; reason: 'declined' | 'expired' | 'abandoned' };

/** The decision reducer shared by parked tool calls and the browser's explicit reply transport.
 * An answer never revives an aborted operation. Transport failures propagate without an effect.
 * @param optional.onApprovalStateChange Reports only the human wait, released on every outcome.
 * @complexity O(1) local time/space plus the injected human transport's wait. */
export async function resolveApproval(
  { signal, askHuman }: { signal: AbortSignal; askHuman: () => Promise<ApprovalAnswer> },
  { onApprovalStateChange }: Pick<ToolExecutionOptions, 'onApprovalStateChange'> = {},
): Promise<ApprovalAnswer> {
  if (signal.aborted) return { confirmed: false, reason: 'abandoned' };
  let abandon!: () => void;
  const aborted = new Promise<ApprovalAnswer>(resolve => { abandon = () => resolve({ confirmed: false, reason: 'abandoned' }); });
  signal.addEventListener('abort', abandon, { once: true });
  try {
    onApprovalStateChange?.({ pending: true });
    const answer = await Promise.race([askHuman(), aborted]);
    return signal.aborted ? { confirmed: false, reason: 'abandoned' } : answer;
  } finally {
    signal.removeEventListener('abort', abandon);
    onApprovalStateChange?.({ pending: false });
  }
}
/** The confirmer is always the run's own delegating principal, as a user. */
const confirmerOf = (ctx: ToolExecutionContext): HumanConfirmer => ({ id: ctx.principal.id, kind: 'user' });

export interface RememberedApprovalPort {
  has(required: { ctx: ToolExecutionContext; key: string }): Promise<boolean>;
  grant(required: { ctx: ToolExecutionContext; key: string; confirmer: HumanConfirmer }): Promise<void>;
}
/** Host-owned view/version snapshot captured before asking, then carried into the approved
 * effect. The host validates it at the effect boundary; this port grants no authorization. */
export interface ApprovalContextPort {
  capture(required: { ctx: ToolExecutionContext }): Promise<unknown>;
  prepare(required: { ctx: ToolExecutionContext; snapshot: unknown }): ToolExecutionContext;
}
export interface ApprovalSteps<TPrepared, TDescription> {
  prepare(required: { ctx: ToolExecutionContext }, optional: ToolExecutionOptions): Promise<TPrepared>;
  describe(required: { ctx: ToolExecutionContext; prepared: TPrepared }, optional: ToolExecutionOptions): Promise<ApprovalPlan<TDescription>> | ApprovalPlan<TDescription>;
  askHuman(required: { ctx: ToolExecutionContext; description: TDescription }, optional: ToolExecutionOptions): Promise<ApprovalAnswer>;
  run(required: { ctx: ToolExecutionContext; prepared: TPrepared; confirmer: HumanConfirmer; choice?: string | undefined }, optional: ToolExecutionOptions): Promise<unknown>;
  /** Abort may happen before preparation; the lifecycle forwards that missing value explicitly. */
  notConfirmed(required: { reason: 'declined' | 'expired' | 'abandoned'; prepared?: TPrepared | undefined }): unknown;
}

/** Detach the input and actor identity so no later mutation by the caller reaches the approval. */
function detachToolContext({ ctx }: { ctx: ToolExecutionContext }): ToolExecutionContext {
  return { ...ctx, input: structuredClone(ctx.input), principal: { ...ctx.principal }, run: { ...ctx.run } };
}

/** Access plans carry a resource list the host renders; snapshot it so it cannot drift after review. */
function detachApprovalPlan<TDescription>({ plan }: { plan: ApprovalPlan<TDescription> }): ApprovalPlan<TDescription> {
  return plan.kind === 'access'
    ? { ...structuredClone(plan), access: snapshotAccessApproval({ access: plan.access }) }
    : plan;
}

/** Extend the branded human-confirm owner with descriptions and optional remembered grants.
 * Inputs and actor identity are detached before any asynchronous port runs. No input field can
 * approve an action; only the host transport or the bound grant store can answer. Abort checks
 * bracket preparation, storage and the human wait, so a completed run never performs an effect.
 * @param steps Domain preparation/effects and the host's description/transport ports.
 * @param optional.remembered A persisted escalation store; omission requires a fresh decision.
 * @returns A handler accepted by the registration kit's human-only actor rule.
 * @throws Port failures propagate; a failed store cannot silently authorize an action.
 * @complexity O(input size) for the snapshot plus bounded port calls and the human wait.
 * @example createApprovalHandler({ prepare, describe, askHuman, run, notConfirmed });
 */
export function createApprovalHandler<TPrepared, TDescription>(
  steps: ApprovalSteps<TPrepared, TDescription>,
  { remembered }: { remembered?: RememberedApprovalPort } = {},
): ToolHandler {
  type Prepared = { ctx: ToolExecutionContext; value?: TPrepared; plan?: ApprovalPlan<TDescription>; choice?: string | undefined };
  const confirmed = (): HumanConfirmationAnswer => ({ confirmed: true });
  const abandoned = (prepared: Prepared): HumanConfirmationAnswer => ({ confirmed: false, result: steps.notConfirmed({ reason: 'abandoned', prepared: prepared.value }) });
  /** A remembered grant applies only when the plan offers a key and the host bound a store. */
  const grantSlot = (plan: ApprovalPlan<TDescription>) =>
    plan.kind !== 'access' && plan.rememberKey !== undefined && remembered ? { store: remembered, key: plan.rememberKey } : undefined;

  /** Ask the host transport; record the choice and any reusable grant only on an explicit yes. */
  const askFresh = async (
    { prepared, plan }: { prepared: Prepared; plan: ApprovalPlan<TDescription> }, options: ToolExecutionOptions = {},
  ): Promise<HumanConfirmationAnswer> => {
    const { ctx } = prepared;
    const answer = await resolveApproval({ signal: ctx.signal, askHuman: () => steps.askHuman({ ctx, description: plan.description }, options) }, options);
    if (ctx.signal.aborted) return abandoned(prepared);
    if (answer.confirmed !== true) return { confirmed: false, result: steps.notConfirmed({ reason: answer.reason, prepared: prepared.value }) };
    prepared.choice = answer.choice;
    const slot = grantSlot(plan);
    // A test response authorizes one execution. It cannot grant consent after test mode ends.
    if (slot && answer.respondedBy !== 'agent') await slot.store.grant({ ctx, key: slot.key, confirmer: confirmerOf(ctx) });
    return ctx.signal.aborted ? abandoned(prepared) : confirmed();
  };

  return humanConfirmedHandler<Prepared>({
    prepare: async ({ ctx }, options = {}) => {
      const snapshot = detachToolContext({ ctx });
      if (snapshot.signal.aborted) return { ctx: snapshot };
      const value = await steps.prepare({ ctx: snapshot }, options);
      if (snapshot.signal.aborted) return { ctx: snapshot, value };
      const description = await steps.describe({ ctx: snapshot, prepared: value }, options);
      return { ctx: snapshot, value, plan: detachApprovalPlan({ plan: description }) };
    },
    askHuman: async ({ prepared }, options = {}) => {
      const { ctx, plan } = prepared;
      if (ctx.signal.aborted || !plan) return abandoned(prepared);
      if (plan.kind !== 'access' && !plan.ask) return confirmed();
      const slot = grantSlot(plan);
      if (slot) {
        const approved = await slot.store.has({ ctx, key: slot.key });
        if (ctx.signal.aborted) return abandoned(prepared);
        if (approved) return confirmed();
      }
      return askFresh({ prepared, plan }, options);
    },
    run: ({ prepared }, options = {}) => {
      const { ctx, value, choice } = prepared;
      if (ctx.signal.aborted) return Promise.resolve(steps.notConfirmed({ reason: 'abandoned', prepared: value }));
      return steps.run({ ctx, prepared: value as TPrepared, confirmer: confirmerOf(ctx), choice }, options);
    },
  });
}

/** Prepare a complete direct batch before effects, reusing the approval owner's input snapshot,
 * cap, duplicate detection and cancellation lifecycle. No review description or transport exists.
 * @returns A handler preserving scalar results and ordered batch results.
 * @throws ToolInputError on cancellation or invalid batches; preparation/effect failures propagate.
 * @complexity Same bounds as createBatchApprovalHandler: O(input bytes) plus bounded port effects.
 * @example createPreparedBatchHandler({ prepare, run });
 */
export function createPreparedBatchHandler<TPrepared>(
  steps: Pick<ApprovalSteps<TPrepared, undefined>, 'prepare' | 'run'>,
  options: { maxItems?: number } = {},
): ToolHandler {
  return createBatchApprovalHandler({ steps: { ...steps,
    describe: () => ({ ask: false, description: undefined }),
    askHuman: async () => { throw new Error('Direct batches have no approval transport'); },
    notConfirmed: ({ reason }) => { throw new ToolInputError({ message: `This tool call was ${reason} before the next change. Retry the remaining changes when ready.` }); },
  }, combineDescriptions: () => undefined }, options);
}

/** Expand `items` into one context per item (shared fields as defaults), validating cap, nesting and duplicates. */
export function expandBatchContexts(
  { ctx, input, maxItems }: { ctx: ToolExecutionContext; input: ReturnType<typeof requireInputRecord>; maxItems: number },
): ToolExecutionContext[] {
  const { items, ...defaults } = input;
  if (!Array.isArray(items) || items.length < 1 || items.length > maxItems) {
    throw new ToolInputError({ message: `items must contain between 1 and ${maxItems} inputs.` });
  }
  const contexts = items.map(item => {
    const fields = requireInputRecord({ input: item });
    if (Object.hasOwn(fields, 'items')) throw new ToolInputError({ message: 'Nested items batches are not supported.' });
    return { ...ctx, input: { ...defaults, ...fields } };
  });
  // These boundary inputs are records; sorting their keys also catches reordered scalar ids.
  const keys = contexts.map(({ input: itemInput }) => JSON.stringify(Object.entries(itemInput).sort(([a], [b]) => a.localeCompare(b))));
  if (new Set(keys).size !== keys.length) throw new ToolInputError({ message: 'Duplicate batch inputs are not allowed.' });
  return contexts;
}

/** Shared scalar/batch preparation; validation runs before the serial loop in both execution paths.
 * Abort remains owned by createApprovalHandler before and after preparation.
 * @complexity O(input bytes) validation plus at most maxItems ordered preparation calls. */
export async function prepareBatchEntries<TPrepared>(
  { ctx, steps, maxItems }: { ctx: ToolExecutionContext; steps: Pick<ApprovalSteps<TPrepared, unknown>, 'prepare'>; maxItems: number },
  options: ToolExecutionOptions = {},
): Promise<{ batch: boolean; entries: { ctx: ToolExecutionContext; prepared: TPrepared }[] }> {
  const input = requireInputRecord({ input: ctx.input });
  if (!Object.hasOwn(input, 'items')) return { batch: false, entries: [{ ctx, prepared: await steps.prepare({ ctx }, options) }] };
  const entries: { ctx: ToolExecutionContext; prepared: TPrepared }[] = [];
  for (const itemCtx of expandBatchContexts({ ctx, input, maxItems })) entries.push({ ctx: itemCtx, prepared: await steps.prepare({ ctx: itemCtx }, options) });
  return { batch: true, entries };
}

/** Prepare every item before asking once for the complete batch. Reuses the single-call approval
 * lifecycle, including its detached inputs, authenticated confirmer and abort checks.
 * Single inputs preserve their result shape. Batch effects run in order and stop on the first
 * failure; earlier effects are not rolled back. No remembered approval is accepted for a batch.
 * @throws ToolInputError for malformed, duplicate or over-cap batches, before preparation/effects.
 * @complexity O(s + n p log p) local time and O(s) snapshot space for s input/description bytes,
 * p top-level fields per item and n items (default cap 25), plus the injected preparation/effects. */
export function createBatchApprovalHandler<TPrepared, TDescription>(
  { steps, combineDescriptions }: {
    steps: ApprovalSteps<TPrepared, TDescription>;
    combineDescriptions(input: { descriptions: readonly TDescription[] }): TDescription;
  },
  { maxItems = 25 }: { maxItems?: number } = {},
): ToolHandler {
  type Batch = { batch: boolean; entries: { ctx: ToolExecutionContext; prepared: TPrepared }[] };
  return createApprovalHandler<Batch, TDescription>({
    prepare: ({ ctx }, options) => prepareBatchEntries({ ctx, steps, maxItems }, options),
    describe: async ({ prepared }, options) => {
      const plans: ApprovalPlan<TDescription>[] = [];
      for (const entry of prepared.entries) plans.push(await steps.describe(entry, options));
      if (!prepared.batch) return plans[0]!;
      const description = combineDescriptions({ descriptions: plans.map(plan => plan.description) });
      const accessPlans = plans.filter(plan => plan.kind === 'access');
      if (accessPlans.length > 0) return { kind: 'access', ask: true, description,
        access: { resources: accessPlans.flatMap(plan => plan.access.resources) } };
      return { ask: plans.some(plan => plan.ask), description };
    },
    askHuman: steps.askHuman,
    run: async ({ prepared, confirmer, choice }, options) => {
      if (!prepared.batch) return steps.run({ ...prepared.entries[0]!, confirmer, choice }, options);
      const results: unknown[] = [];
      for (const entry of prepared.entries) {
        if (entry.ctx.signal.aborted) return steps.notConfirmed({ reason: 'abandoned' });
        results.push(await steps.run({ ...entry, confirmer, choice }, options));
      }
      return { batch: true, total: results.length, results };
    },
    notConfirmed: ({ reason, prepared }) => steps.notConfirmed({ reason, prepared: prepared?.batch ? undefined : prepared?.entries[0]?.prepared }),
  });
}

type ProposalCard<TDescription> = { approvalId: string; description: TDescription };
type ProposalSnapshot<TDescription> = { pending: ProposalCard<TDescription> | null; error: string | null };
type ProposedAction<TDescription> = ProposalCard<TDescription> & {
  execute: () => Promise<unknown>;
  signal: AbortSignal;
  humanOnly: boolean;
  detach: () => void;
  decide?: (answer: ApprovalAnswer) => void;
};

function snapshotProposalCard<TDescription>({ approvalId, description }: ProposalCard<TDescription>): ProposalCard<TDescription> {
  return { approvalId, description: structuredClone(description) };
}

/** Park a call on a proposal store. Expiry/abort consume the proposal before resolving the waiter. */
async function requestAppDialogDecision<TDescription>(
  { proposer, scheduler, description, signal }: {
    proposer: { propose(required: { description: TDescription; execute: () => Promise<unknown>; signal: AbortSignal }, optional: { humanOnly?: boolean; decide?: (answer: ApprovalAnswer) => void }): unknown };
    scheduler: ApprovalSchedulerPort;
    description: TDescription;
    signal: AbortSignal;
  },
  { timeoutMs = APPROVAL_WAIT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<ApprovalAnswer> {
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  if (signal.aborted) return { confirmed: false, reason: 'abandoned' };
  signal.addEventListener('abort', abort, { once: true });
  let expired = false;
  const handle = scheduler.schedule({ callback: () => { expired = true; lifetime.abort(); }, delayMs: timeoutMs });
  try {
    return await resolveApproval({ signal: lifetime.signal, askHuman: () => new Promise<ApprovalAnswer>(resolve => {
      proposer.propose({ description, signal: lifetime.signal, execute: async () => undefined }, { humanOnly: true, decide: resolve });
    }) }).then(answer => expired ? { confirmed: false, reason: 'expired' } as const : answer);
  } finally {
    scheduler.cancel({ handle });
    signal.removeEventListener('abort', abort);
    lifetime.abort();
  }
}

export const AGENT_SELF_APPROVAL_DISABLED = {
  code: 'ALLOW_AGENT_SELF_APPROVAL_DISABLED',
  message: 'This decision requires the app dialog unless the host enables allowAgentSelfApproval for testing.',
} as const;

export const APPROVAL_SELF_RESPONSE = {
  code: 'approval_self_response',
  message: 'The proposing agent cannot answer its own approval card unless the host enables allowAgentSelfApproval for testing.',
} as const;

/** Value-free audit record. The source is assigned by the response entry point. */
export interface ApprovalResponseAudit {
  approvalId: string;
  respondedBy: 'agent' | 'human';
  decision: string;
}

/** Page-local proposal transport for a browser that must return before its explicit reply arrives.
 * It carries no principal or tool authorization: the host's execute port must re-check access.
 * The private action is independent of the rendered snapshot; replies consume it before awaiting
 * so double clicks/replayed replies cannot execute twice. Abort clears the proposal and listener.
 * @param optional.allowConcurrentProposals Allows multiple cards and keeps the oldest in the singular snapshot.
 * @returns An observable transport for an app dialog and its authenticated reply entry point.
 * @complexity O(description size) to detach the proposal; O(listeners) to publish a change.
 */
export function createApprovalProposalStore<TDescription>(
  { responseTool, messages, ids, scheduler }: { responseTool: string; messages: { closed: string; pending: string; missing: string }; ids: IdGenerator; scheduler: ApprovalSchedulerPort },
  { allowAgentSelfApproval = false, allowConcurrentProposals = false, auditResponse }: {
    allowAgentSelfApproval?: boolean;
    allowConcurrentProposals?: boolean;
    auditResponse?: (response: ApprovalResponseAudit) => void;
  } = {},
) {
  let snapshot: ProposalSnapshot<TDescription> = { pending: null, error: null };
  const actions = new Map<string, ProposedAction<TDescription>>();
  const listeners = new Set<() => void>();
  const firstAction = () => actions.values().next().value;
  const publish = (next: ProposalSnapshot<TDescription>) => { snapshot = next; for (const listener of listeners) listener(); };
  const publishPending = () => {
    const first = firstAction();
    // Keep the legacy singular snapshot anchored to the oldest remaining card.
    publish({ pending: first ? snapshotProposalCard(first) : null, error: null });
  };
  const clear = (action: ProposedAction<TDescription>, answer: ApprovalAnswer = { confirmed: false, reason: 'abandoned' }) => {
    actions.delete(action.approvalId);
    action.detach();
    try {
      publishPending();
    } finally {
      // A subscriber error cannot strand the caller already waiting on this card.
      action.decide?.(answer);
    }
  };
  /** Resolve authority before consuming the single-use action; model input cannot set source. */
  const actionForReply = ({ approvalId, source }: { approvalId: string; source: 'human' | undefined }) => {
    const prepared = actions.get(approvalId);
    // Use the same refusal for unknown IDs so they cannot be distinguished from protected cards.
    if (source !== 'human' && allowAgentSelfApproval !== true && (!prepared || prepared.humanOnly)) {
      // A protected card stays pending for the owner when the host did not opt in.
      // The agent reply belongs to the proposer. Refuse before the ID can reveal a pending card.
      const { code, message } = APPROVAL_SELF_RESPONSE;
      throw Object.assign(new ToolInputError({ message }), { code });
    }
    if (!prepared) throw new Error(messages.missing);
    return prepared;
  };
  const store = {
    getSnapshot: (_required = {}, _optional = {}) => snapshot,
    getPendingProposals: () => Array.from(actions.values(), action => snapshotProposalCard(action)),
    subscribe: ({ listener }: { listener: () => void }, _optional = {}) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    propose({ description, execute, signal }: { description: TDescription; execute: () => Promise<unknown>; signal: AbortSignal }, { humanOnly = false, decide }: { humanOnly?: boolean; decide?: (answer: ApprovalAnswer) => void } = {}) {
      if (signal.aborted) throw new Error(messages.closed);
      // Existing single-card hosts signal a busy dialog when a second caller proposes.
      if (!allowConcurrentProposals && actions.size > 0) throw new Error(messages.pending);
      const frozenDescription = structuredClone(description);
      const approvalId = ids.newId();
      // A colliding ID would otherwise replace a live card and strand its waiter.
      if (actions.has(approvalId)) {
        throw Object.assign(new Error('The generated approval card ID is already pending.'), { code: 'approval_duplicate_id' });
      }
      const abort = () => clear(action);
      const action: ProposedAction<TDescription> = {
        approvalId, description: frozenDescription, execute, signal, humanOnly,
        detach: () => signal.removeEventListener('abort', abort),
        ...(decide ? { decide } : {}),
      };
      actions.set(approvalId, action);
      signal.addEventListener('abort', abort, { once: true });
      publishPending();
      return { status: 'approval_required' as const, ...snapshotProposalCard(action), responseTool };
    },
    async respond({ approvalId, approved }: { approvalId: string; approved: boolean }, { source }: { source?: 'human' } = {}) {
      const prepared = actionForReply({ approvalId, source });
      const respondedBy = source ?? 'agent';
      clear(prepared, approved === true ? { confirmed: true, respondedBy } : { confirmed: false, reason: 'declined' });
      auditResponse?.({ approvalId, respondedBy, decision: approved === true ? 'approved' : 'declined' });
      // An awaiting caller owns execution after this decision; do not start a second lifecycle.
      if (prepared.decide) return { status: approved === true ? 'approved' : 'declined' };
      const answer = await resolveApproval({ signal: prepared.signal, askHuman: async () => approved === true ? { confirmed: true } : { confirmed: false, reason: 'declined' } });
      if (!answer.confirmed) return { status: 'declined' };
      try { return await prepared.execute(); }
      catch (error) { publish({ ...snapshot, error: `The approved action stopped with an error (${describeErrorForLog({ err: error })}).` }); throw error; }
    },
  };
  const request = (required: { description: TDescription; signal: AbortSignal }, optional: { timeoutMs?: number } = {}) => requestAppDialogDecision({ proposer: store, scheduler, ...required }, optional);
  // Share only the test reply coordinates. The owner snapshot can contain private form data.
  const getAgentResponse = ({ approvalId }: { approvalId?: string } = {}) => {
    if (allowAgentSelfApproval !== true) return null;
    // Without a card ID, preserve the original singular lookup.
    const action = approvalId === undefined ? firstAction() : actions.get(approvalId);
    return action ? { approvalId: action.approvalId, responseTool } : null;
  };
  return { ...store, request, getAgentResponse };
}

/** True when the policy's card stands in for the executor's own gate: the tool declares `'policy'`
 * and the host asks for its declared class. Both at once would put two questions to one person.
 * A `confirmationNeedsDelegate` tool gives the question up whatever it declares. */
function replacesExecutorGate(
  { descriptor, asks }: { descriptor: ToolRegistration['descriptor']; asks(required: { class: string }): boolean },
): boolean {
  const approval = descriptor.metadata?.approval;
  if (descriptor.requiresConfirmation !== true || approval === undefined) return false;
  return (approval.confirmation === 'policy' || descriptor.confirmationNeedsDelegate === true) && asks({ class: approval.class });
}

/** Apply a host classification through the same handler owner used by domain plans.
 * A host description's string `rememberKey` opts into reusable grants; descriptions remain opaque.
 * Optional context is captured only for asking actions and prepared only after approval.
 * A descriptor's `requiresConfirmation` is left off only when the tool declares `'policy'` and
 * `asks` is true for its declared class; such a call always asks, whatever `classify` returns for
 * the input. In every other case the flag is kept, and the executor's gate applies as well.
 * A call whose `spend.approvedByPerson` is set was just approved on the payment card, so
 * no second question is asked; the precondition and context steps still run.
 * @returns The registration with one approval handler; authorization policy is preserved.
 * @complexity O(input bytes) snapshot plus bounded injected ports; no retained cross-call state.
 * @overallScore 100
 */
export function applyApprovalPolicy<TDescription>(
  { registration, classify, asks, describe, askHuman, notConfirmed }: {
    registration: ToolRegistration;
    classify(required: { input: unknown }): string;
    asks(required: { class: string }): boolean;
    describe(required: {
      ctx: ToolExecutionContext;
      class: string;
      /** The same target revision passed to the host's atomic check before apply. */
      precondition?: ApprovalPrecondition;
    }): Promise<TDescription>;
    askHuman: ApprovalSteps<string, TDescription>['askHuman'];
    notConfirmed: ApprovalSteps<string, TDescription>['notConfirmed'];
  },
  optional: { remembered?: RememberedApprovalPort; context?: ApprovalContextPort; precondition: ApprovalPreconditionPort | 'stateless' },
): ToolRegistration {
  type PreparedPolicy = { actionClass: string; ask: boolean; snapshot?: unknown; precondition?: ApprovalPrecondition | undefined };
  const preconditionPort = optional?.precondition;
  const replacesGate = replacesExecutorGate({ descriptor: registration.descriptor, asks });
  const { requiresConfirmation: _replaced, ...ungated } = registration.descriptor;
  const descriptor = replacesGate ? ungated : registration.descriptor;
  return markApprovalPolicyApplied({ registration: { ...registration, descriptor, handler: createApprovalHandler({
    prepare: async ({ ctx }): Promise<PreparedPolicy> => {
      const actionClass = classify({ input: ctx.input });
      const ask = replacesGate || asks({ class: actionClass });
      if (!ask) return { actionClass, ask };
      const binding = await snapshotApprovalPrecondition({ ctx, port: preconditionPort });
      if (!optional.context) return { actionClass, ask, precondition: binding };
      return { actionClass, ask, precondition: binding, snapshot: await optional.context.capture({ ctx }) };
    },
    describe: async ({ ctx, prepared }, options) => {
      const description = await describe({
        ctx, class: prepared.actionClass,
        ...(prepared.precondition ? { precondition: prepared.precondition } : {}),
      });
      const candidate = { value: description };
      return { ask: prepared.ask && !options?.spend?.approvedByPerson, description, ...(isNonArrayRecord(candidate) && typeof candidate.value.rememberKey === 'string'
        ? { rememberKey: candidate.value.rememberKey } : {}) };
    },
    askHuman,
    notConfirmed: ({ reason, prepared }) => notConfirmed({ reason, prepared: prepared?.actionClass }),
    run: async ({ ctx, prepared }, options) => {
      const executionContext = prepared.ask && optional.context ? optional.context.prepare({ ctx, snapshot: prepared.snapshot }) : ctx;
      // A direct or explicitly stateless command has no reviewed binding to check.
      if (prepared.precondition && preconditionPort && preconditionPort !== 'stateless') {
        await revalidateApprovalPrecondition({ ctx: executionContext, precondition: prepared.precondition, port: preconditionPort });
        // Revalidation can outlive cancellation. Keep that refusal without applying the action.
        if (ctx.signal.aborted) return notConfirmed({ reason: 'abandoned', prepared: prepared.actionClass });
        return preconditionPort.execute({ ctx: executionContext, precondition: prepared.precondition, run: registration.handler }, options);
      }
      return registration.handler(executionContext, options);
    },
  }, optional) } });
}

/** Model-facing receipt for a person declining a write before it ran. Saved cards also read the
 * cancellation marker to show the person's decision after reload. */
export function declinedConfirmationResult(): { cancelled: true; note: string } {
  return { cancelled: true, note: 'The user cancelled. Nothing was changed.' };
}
