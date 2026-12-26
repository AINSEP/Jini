import { ToolInputError } from '@jini-ai/core';
/**
 * `FrontendSessionRegistry` — the addressing layer between a run and an attached surface.
 *
 * Everything else on the delegated-tool path already exists: a CLI agent calls the injected MCP
 * server, which posts `{runId, toolUseId, toolId, input}` back over loopback, which reaches
 * `DelegatedToolBridge` and then `ToolExecutor`. What was missing is one concept — **a run has an
 * id, a browser tab has nothing**, so a tool call arrives with no addressee. This registry is that
 * addressee: a surface attaches itself against a run, and a tool handler can then reach *that*
 * surface, execute a capability there, and get an answer back.
 *
 * Deliberately generic. This module knows nothing about `page.*`, the DOM, or chat — it routes an
 * opaque `capabilityId` plus an opaque input to whichever surface claimed that capability. The
 * vocabulary of what can be executed is the host's to define (see `@jini-ai/agentic`), which is what
 * keeps a browser concept out of a server package.
 *
 * It also introduces **no second execution path**. The registry is only reachable from inside a
 * `ToolHandler`, so every call through it has already passed `ToolExecutor`'s authorization,
 * confirmation, timeout, cancellation, truncation, and audit trail. A route that called `invoke`
 * directly would be strictly weaker, which is exactly the failure this design exists to avoid.
 *
 * That statement is about *this* path, and is worth stating precisely, because one ungated path
 * does exist elsewhere: a frontend may register the same capabilities with the browser's in-page
 * WebMCP surface, where a caller has no run and no principal and therefore never reaches
 * `ToolExecutor` at all. Nothing in this package can gate that — it happens entirely in the page —
 * so it is off unless a host opts in (`@jini-ai/chat-react`'s `agentControl.webmcp`). A reader who
 * takes "no second execution path" as a whole-system guarantee would be wrong; it is a guarantee
 * about everything that arrives here.
 *
 * **Attaching and binding are separate on purpose.** A surface attaches once, when it opens — a
 * chat pane mounts long before the user sends anything, and runs are created per message, so a
 * surface cannot know a run id at attach time. A run is *bound* to the surface that originated it
 * when it starts. Beyond matching reality, this dissolves the worst routing hazard by construction:
 * a run has exactly one originating surface, so a capability call can never be ambiguous between
 * two open tabs, and no tie-break heuristic is needed that could act on a window nobody is
 * watching.
 *
 * Three failure modes are handled explicitly rather than left to chance:
 *
 * 1. **A capability nothing can serve** — no surface bound to the run, or one that does not claim
 *    the capability. Both fail closed with a message naming what was missing, never hang.
 * 2. **A duplicate answer** (stream reconnect, retried POST, a surface that answers twice).
 *    {@link FrontendSessionRegistry.settle} is idempotent and reports whether it was the one that
 *    settled the invocation; the pending map *is* the idempotency store.
 * 3. **A surface that never answers** (backgrounded tab, closed laptop). `invoke` rejects on its
 *    caller's `AbortSignal`, which inside a handler is `ToolExecutor`'s own timeout/cancel signal —
 *    so the existing `timeoutMs` on a tool descriptor covers this for free.
 */
import { randomUUID } from 'node:crypto';
import type { ToolApprovalDecision, ToolExecutionOptions } from '@jini-ai/core';
import type { FrontendSessionOwner } from "@jini-ai/core/contracts/site/daemon";

export type { FrontendSessionOwner } from "@jini-ai/core/contracts/site/daemon";

/** The token could not bind this owner. The reason stays ambiguous even for authenticated requests. */
export class FrontendBindingRefusal extends Error {
  constructor({ runId }: { runId: string }) {
    super(`FrontendSessionRegistry: cannot bind run "${runId}" — unknown or expired bind token`);
    this.name = 'FrontendBindingRefusal';
  }
}

/** Shared owner comparison for attachment, binding and human-only reply gates. */
export function sameFrontendOwner({ expected: a, actual: b }: { expected: FrontendSessionOwner | undefined; actual: FrontendSessionOwner | undefined }, _options = {}): boolean {
  if (!a || !b) return a === b;
  return a.workspaceId === b.workspaceId && a.principalId === b.principalId && a.tabId === b.tabId;
}

/** A surface that has attached itself and can execute capabilities on a bound run's behalf. */
export interface FrontendSessionDescriptor {
  /** Identifies this surface. Minted by the host at attach time; opaque here. */
  readonly sessionId: string;
  readonly owner?: FrontendSessionOwner;
  /** Host-authenticated quota scopes (e.g. guest and trusted client IP), never browser claims. */
  readonly capacityKeys?: readonly string[];
  /**
   * Capability ids this surface claims it can execute. A call for anything this surface does not
   * claim fails closed rather than hanging.
   */
  readonly capabilities: readonly string[];
}

/** One capability call pushed to a surface, awaiting exactly one answer. */
export interface FrontendInvocation {
  /** Correlates the answer with this call. Minted here, never supplied by the surface. */
  readonly invocationId: string;
  readonly capabilityId: string;
  readonly input: Record<string, unknown>;
}

/**
 * Run-specific delivery for one authenticated binding. When a binding opts in, its invocations go
 * here instead of the session-wide stream: registry-authenticated delivery chooses one browser.
 * Delivery alone is not permission — the receiver must still `begin` the invocation against the
 * live binding before it acts, and its result is refused until it has.
 */
export type FrontendInvocationDelivery = (required: { readonly runId: string; readonly invocation: FrontendInvocation }, optional?: Record<string, never>) => void;

/** A surface's answer. A refusal is an outcome, not a transport failure. */
export type FrontendOutcome =
  | { readonly ok: true; readonly output: unknown }
  | { readonly ok: false; readonly message: string; readonly onRefusal?: (toolCallId: string) => void };

export interface FrontendSessionHandle {
  begin(required: { runId: string; invocationId: string }, optional?: Record<string, never>): boolean;
  readonly sessionId: string;
  /**
   * Secret that proves a caller is the surface this handle belongs to, and the only thing that
   * may cross a wire to bind a run (see {@link FrontendSessionRegistry.bindRunByToken}).
   *
   * Separate from `sessionId` on purpose. The session id is *addressing*, not authority: it
   * appears in a URL path (`/api/frontend-sessions/:sessionId/responses`), and URLs leak by
   * default — into access logs, proxies, browser history, `Referer` headers, and crash reports.
   * Binding a run is the act that hands an agent control of a real user's screen, so it must not
   * be authorized by a value the system is already scattering across places designed to be read.
   */
  readonly bindToken: string;
  /**
   * Detaches the surface. Every invocation still awaiting it is rejected rather than left pending,
   * so a closed tab surfaces as a failed tool call instead of a run that never finishes.
   */
  detach(_args: Record<string, never>): void;
}

export interface FrontendSessionRegistry {
  begin(required: { runId: string; invocationId: string; owner: FrontendSessionOwner }, optional?: Record<string, never>): boolean;
  /** HTTP response authentication; possession of a URL session id grants nothing. */
  ownsSession(args: { sessionId: string; owner: FrontendSessionOwner; bindToken: string }): boolean;
  /**
   * After `ownsSession` said no: which half failed. Diagnostic only, for the host's own logs; never
   * send it to the caller. Optional so a host's own registry keeps working without it.
   */
  sessionRefusal?(args: { sessionId: string; owner: FrontendSessionOwner; bindToken: string }): 'bind-token' | 'owner';
  /**
   * Registers a surface and the function that pushes invocations to it (an SSE write, a WebSocket
   * send, an in-process call for a browser-resident caller that needs no relay at all).
   *
   * For an authenticated surface, `resumeBindToken` restores its existing run bindings only.
   * Matching the original workspace, principal and tab is required even with the prior token.
   * `close` lets a replacement close a prior transport if its disconnect has not arrived yet.
   * @throws If `sessionId` is already attached.
   */
  attach(args: { readonly descriptor: FrontendSessionDescriptor; readonly resumeBindToken?: string; readonly close?: () => void; readonly deliver: (invocation: FrontendInvocation) => void; readonly cancel?: (args: { invocationId: string }) => void }
  ): FrontendSessionHandle;
  /**
   * Associates a started run with the surface that originated it, so capability calls made by that
   * run's agent reach that surface. Re-binding the same run to the same session is a no-op; binding
   * it to a different one replaces the association, which is what a host should do when a run is
   * genuinely taken over.
   *
   * @returns A function that removes this association — call it when the run reaches a terminal
   * state so a long-lived surface does not accumulate bindings for runs that ended.
   * @throws If `sessionId` is not attached. Binding a run to a surface that is already gone would
   * produce calls that hang until their tool timeout instead of failing immediately.
   */
  bindRun(args: { readonly runId: string; readonly sessionId: string }): () => void;
  /** Acknowledges human-wait progress only for a still-pending invocation on this session. */
  progress(args: { sessionId: string; invocationId: string; pending: boolean; decision?: ToolApprovalDecision }): boolean;
  /**
   * Binds a run to whichever surface holds `bindToken` — the wire-safe form of {@link bindRun}.
   *
   * **Use this for anything a caller supplied.** `bindRun` trusts its `sessionId` argument
   * completely, which is correct for a composition root choosing among surfaces it already knows
   * about, and unsafe the moment the id came from outside: session ids travel in URLs, so a caller
   * that observed one in a log could bind *its* run to *someone else's* tab and drive that screen.
   * A bind token is minted per surface, delivered once over that surface's own stream, and never
   * appears in a URL.
   *
   * @returns The same unbind function `bindRun` returns.
   * @throws If no attached surface holds this token. The message deliberately does not
   * distinguish "never existed" from "detached" — telling a caller which one it guessed is how a
   * probe learns whether a token is worth retrying.
   */
  bindRunByToken(args: { readonly runId: string; readonly bindToken: string; readonly owner?: FrontendSessionOwner }, optional?: { readonly deliverInvocation?: FrontendInvocationDelivery }): () => void;
  /**
   * Routes one capability call to the surface bound to `runId` and resolves with its output.
   *
   * @throws If no surface is bound to `runId`, if the bound surface does not claim `capabilityId`,
   * if delivery fails, if the surface answers with a refusal, or if `signal` aborts first.
   */
  invoke(args: { readonly runId: string; readonly capabilityId: string; readonly input: Record<string, unknown> }, optionalArgs?: { readonly toolCallId?: string; readonly signal?: AbortSignal; readonly onApprovalStateChange?: ToolExecutionOptions["onApprovalStateChange"] }
  ): Promise<unknown>;
  /**
   * Settles a pending invocation with the surface's answer.
   *
   * @returns `true` if this call settled it; `false` if it was already settled, unknown, or belongs
   * to a different session — the duplicate-answer case, which is a no-op by design.
   */
  settle(args: { readonly sessionId: string; readonly invocationId: string; readonly outcome: FrontendOutcome }): boolean;
  /**
   * Capability ids reachable for `runId` right now — empty when nothing is bound. A caller uses
   * this to advertise only what can actually be served, so an agent is never offered a capability
   * that would fail the moment it tried.
   */
  capabilitiesFor(args: { readonly runId: string }): readonly string[];
  /** The surface bound to `runId`, or `undefined` when there is none. */
  sessionFor(args: { readonly runId: string }): FrontendSessionDescriptor | undefined;
}

export interface CreateFrontendSessionRegistryOptions {
  readonly maxSessions?: number;
  readonly maxSessionsPerKey?: number;
  /** Injectable id source for invocation ids — defaults to `randomUUID`. Test-only hook. */
  readonly newInvocationId?: () => string;
  /**
   * Injectable source for bind tokens — defaults to `randomUUID`. Test-only hook.
   *
   * A production override must be unguessable: this value is the sole authority for binding a run
   * to a surface, so a predictable sequence would reintroduce exactly the hazard
   * {@link FrontendSessionRegistry.bindRunByToken} exists to close.
   */
  readonly newBindToken?: () => string;
}

interface PendingInvocation {
  readonly toolCallId?: string;
  readonly runId: string;
  /** Set only for opted-in delivery: the exact binding that delivered it, which alone may claim it. */
  readonly binding?: RunBinding;
  begun?: boolean;
  approvalPending?: boolean;
  approvalRecorded?: boolean;
  readonly onApprovalStateChange?: ToolExecutionOptions["onApprovalStateChange"];
  readonly resolve: (output: unknown) => void;
  readonly reject: (error: Error) => void;
  /** Removes the abort listener; called on every settlement path so a long run cannot leak them. */
  readonly dispose: () => void;
}

/** One run's binding. Compared by identity so a rebind (even to the same tab) is a new claim scope.
 * Its lifetime belongs to the run, even when its owned stream reconnects. */
interface RunBinding {
  session: AttachedSession | undefined;
  recovery?: { readonly owner: FrontendSessionOwner; readonly bindToken: string };
  readonly deliverInvocation?: FrontendInvocationDelivery;
}

interface AttachedSession {
  readonly bindToken: string;
  readonly close?: () => void;
  readonly cancel?: (args: { invocationId: string }) => void;
  readonly descriptor: FrontendSessionDescriptor;
  readonly deliver: (invocation: FrontendInvocation) => void;
  readonly pending: Map<string, PendingInvocation>;
}

/** Expected admission refusal; HTTP maps it to a quiet 429 before opening SSE. */
export class FrontendSessionCapacityError extends Error {
  constructor() { super('Frontend session capacity reached'); this.name = 'FrontendSessionCapacityError'; }
}

function countSessionsForKey(sessions: ReadonlyMap<string, AttachedSession>, key: string): number {
  let count = 0;
  for (const session of sessions.values()) {
    if (session.descriptor.capacityKeys?.includes(key)) count++;
  }
  return count;
}

/** Admission is synchronous with attach, so concurrent opens cannot oversubscribe a scope.
 * O(s × k) over the bounded live sessions and the host's quota keys; no retained IP counters.
 * Detach automatically releases capacity, including stale handles and expired connections. */
function assertSessionCapacity({ sessions, descriptor, options }: {
  sessions: ReadonlyMap<string, AttachedSession>; descriptor: FrontendSessionDescriptor; options: CreateFrontendSessionRegistryOptions;
}): void {
  if (options.maxSessions !== undefined && sessions.size >= options.maxSessions) throw new FrontendSessionCapacityError();
  if (options.maxSessionsPerKey === undefined) return;
  for (const key of descriptor.capacityKeys ?? []) {
    const count = countSessionsForKey(sessions, key);
    if (count >= options.maxSessionsPerKey) throw new FrontendSessionCapacityError();
  }
}

function createFrontendRegistryState() {
  const sessions = new Map<string, AttachedSession>();
  /**
   * run id → the *attachment* serving it, deliberately not its session id.
   *
   * A session id is reusable by design: a surface that reconnects (tab reload, dropped stream)
   * re-attaches under the same id, which is what makes the id useless as an ownership test. Keying
   * on the attachment object makes every ownership comparison below identity-based, so a handle or
   * unbind closure left over from a previous attachment is inert instead of silently unrouting the
   * live surface that replaced it.
   */
  const runBindings = new Map<string, RunBinding>();
  /** Live bind token → session id. A detached token can resume eligible runs but cannot bind new ones. */
  const bindTokens = new Map<string, string>();

  return { sessions, runBindings, bindTokens };
}

/**
 * Whether `claims` (one surface's `descriptor.capabilities`) covers `capabilityId` — either by
 * naming it exactly, or by naming a trailing-dot PREFIX it falls under (`'webmcp.'` covers
 * `'webmcp.add_note'`). No real capability id ends in `.` (every shipped manifest — `page.*`,
 * `chat.*` — is `word.word`), so that trailing dot is an unambiguous, self-describing signal
 * rather than a second field this descriptor would need to carry.
 *
 * This existed only as a doc-comment promise until found broken 2026-07-28: `@jini-ai/chat-react`'s
 * `createFrontendSessionBridge({ executors })` claims a bare prefix precisely so "a consumer
 * exposes verbs the engine has never heard of" (its own module doc), but this function used to
 * do a plain `.includes(capabilityId)` — which a prefix can never satisfy, since the claimed
 * string and the called id are never equal. Every `executors`-backed capability therefore failed
 * every call with "does not offer", 100% of the time, for every consumer, since the feature
 * shipped — caught by a real end-to-end run (a live browser, a live daemon, a real coding agent),
 * not a unit test: the existing tests exercise the client's claim-construction and the server's
 * exact-match check in isolation, and each was internally consistent, so neither caught the two
 * disagreeing about what a prefix claim means.
 */
export function coversCapability(claims: readonly string[], capabilityId: string): boolean {
  return claims.some((claim) => claim === capabilityId || (claim.endsWith('.') && capabilityId.startsWith(claim)));
}

/** Resolves the surface that may serve this call, or explains precisely what is missing. */
function resolveTarget(runId: string, capabilityId: string, runBindings: ReadonlyMap<string, RunBinding>) {
  const binding = runBindings.get(runId);
  const session = binding?.session;
  if (!binding || !session) {
    throw new Error(`no frontend is bound to run "${runId}", so "${capabilityId}" cannot be executed`);
  }
  if (!coversCapability(session.descriptor.capabilities, capabilityId)) {
    throw new Error(
      `the frontend bound to run "${runId}" does not offer "${capabilityId}" `
      + `(it offers: ${session.descriptor.capabilities.join(', ') || 'nothing'})`,
    );
  }
  return { binding, session };
}

function begin({ state, session, runId, invocationId }: {
  state: ReturnType<typeof createFrontendRegistryState>; session: AttachedSession; runId: string; invocationId: string;
}): boolean {
  const binding = state.runBindings.get(runId);
  if (binding?.session !== session) return false;
  const entry = session.pending.get(invocationId);
  if (!entry || entry.runId !== runId || entry.begun) return false;
  // `begin` must claim the invocation against the live binding that delivered it, not merely the same tab.
  if (entry.binding && entry.binding !== binding) return false;
  entry.begun = true;
  return true;
}

type RegistryState = ReturnType<typeof createFrontendRegistryState>;
type AttachmentInput = Parameters<FrontendSessionRegistry['attach']>[0];

function detachSession({ state, session }: { state: RegistryState; session: AttachedSession }): void {
  const { descriptor, bindToken, pending } = session;
  // A late close from the old stream must never remove a replacement that reused its session id.
  // Only tear down state this attachment still owns. A stale handle — one whose attachment
  // already detached and whose session id has since been re-attached — must not remove the
  // replacement or its bindings; the replacement's own token/pending state is not this
  // handle's to invalidate. `bindTokens` needs no check of its own: `bindToken` is
  // minted per attachment, so this entry can only ever be this attachment's own.
  if (state.sessions.get(descriptor.sessionId) !== session) return;
  state.sessions.delete(descriptor.sessionId);
  state.bindTokens.delete(bindToken);
  for (const [runId, binding] of state.runBindings) {
    if (binding.session !== session) continue;
    if (binding.recovery) {
      binding.session = undefined;
    } else state.runBindings.delete(runId);
  }
  for (const entry of pending.values()) {
    entry.dispose();
    entry.onApprovalStateChange?.({ pending: false });
    entry.reject(new Error(`frontend session "${descriptor.sessionId}" detached before answering`));
  }
  pending.clear();
}

function recoverBindings({ state, session, previousToken }: { state: RegistryState; session: AttachedSession; previousToken: string }): void {
  const owner = session.descriptor.owner;
  if (!owner) return;
  for (const binding of state.runBindings.values()) {
    const recovery = binding.recovery;
    if (recovery?.bindToken !== previousToken || !sameFrontendOwner({ expected: recovery.owner, actual: owner })) continue;
    binding.session = session;
    binding.recovery = { owner: { ...owner }, bindToken: session.bindToken };
  }
}

/** A matching live stream is replaced even if the browser's old connection has not closed yet. */
function previousAttachment({ state, descriptor, resumeBindToken }: Pick<AttachmentInput, 'descriptor' | 'resumeBindToken'> & { state: RegistryState }): AttachedSession | undefined {
  if (!descriptor.owner || !resumeBindToken) return undefined;
  const sessionId = state.bindTokens.get(resumeBindToken);
  const session = sessionId === undefined ? undefined : state.sessions.get(sessionId);
  return sameFrontendOwner({ expected: session?.descriptor.owner, actual: descriptor.owner }) ? session : undefined;
}

function admitAttachment({ state, options, descriptor, previous }: {
  state: RegistryState; options: CreateFrontendSessionRegistryOptions; descriptor: FrontendSessionDescriptor; previous: AttachedSession | undefined;
}): void {
  const counted = previous ? new Map(state.sessions) : state.sessions;
  if (previous) counted.delete(previous.descriptor.sessionId);
  assertSessionCapacity({ sessions: counted, descriptor, options });
  if (counted.has(descriptor.sessionId)) {
    throw new Error(`FrontendSessionRegistry: session "${descriptor.sessionId}" is already attached`);
  }
}

function createSessionAttachment(state: RegistryState, options: CreateFrontendSessionRegistryOptions, newBindToken: () => string) {
  const { sessions, bindTokens } = state;
  return function attach({ descriptor, deliver, cancel, close, resumeBindToken }: AttachmentInput): FrontendSessionHandle {
    const previous = previousAttachment({ state, descriptor, ...(resumeBindToken ? { resumeBindToken } : {}) });
    admitAttachment({ state, options, descriptor, previous });
    const bindToken = newBindToken();
    const session: AttachedSession = { descriptor, bindToken, deliver, ...(cancel ? { cancel } : {}), ...(close ? { close } : {}), pending: new Map() };
    if (previous) {
      detachSession({ state, session: previous });
      previous.close?.();
    }
    sessions.set(descriptor.sessionId, session);
    bindTokens.set(bindToken, descriptor.sessionId);
    if (resumeBindToken) recoverBindings({ state, session, previousToken: resumeBindToken });
    return {
      sessionId: descriptor.sessionId,
      bindToken,
      begin: ({ runId, invocationId }, _optional: Record<string, never> = {}) => begin({ state, session, runId, invocationId }),
      detach: () => detachSession({ state, session }),
    };
  };
}

function createRunBindings(state: ReturnType<typeof createFrontendRegistryState>) {
  const { sessions, runBindings, bindTokens } = state;
  function bindRun({ runId, sessionId }: { readonly runId: string; readonly sessionId: string }, { deliverInvocation }: { readonly deliverInvocation?: FrontendInvocationDelivery } = {}): () => void {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      throw new Error(`FrontendSessionRegistry: cannot bind run "${runId}" to unattached session "${sessionId}"`);
    }
    const binding: RunBinding = { session, ...(deliverInvocation ? { deliverInvocation } : {}) };
    runBindings.set(runId, binding);
    return () => {
      // Only release a binding this call still owns: a run taken over by another surface must not
      // have its newer binding torn down by the older one\'s cleanup. Compared by binding identity,
      // not session id, so re-attaching under the same id also counts as a takeover, and the
      // delivery port retires with exactly the binding that stored it.
      if (runBindings.get(runId) === binding) runBindings.delete(runId);
    };
  }

  function bindRunByToken({ runId, bindToken, owner }: { readonly runId: string; readonly bindToken: string; readonly owner?: FrontendSessionOwner }, optional: { readonly deliverInvocation?: FrontendInvocationDelivery } = {}): () => void {
    const sessionId = bindTokens.get(bindToken);
    // One message for both "no such token" and "the surface holding it detached". Distinguishing
    // them tells a caller whether a guess was close, which is the feedback a probe needs and the
    // only feedback it needs.
    if (sessionId === undefined || !sameFrontendOwner({ expected: sessions.get(sessionId)?.descriptor.owner, actual: owner })) {
      throw new FrontendBindingRefusal({ runId });
    }
    const release = bindRun({ runId, sessionId }, optional);
    // Keep only the proof for an authenticated run when its stream closes.
    const binding = runBindings.get(runId);
    if (owner && binding && !optional.deliverInvocation) binding.recovery = { owner: { ...owner }, bindToken };
    return release;
  }
  return { bindRun: (args: { readonly runId: string; readonly sessionId: string }) => bindRun(args), bindRunByToken };
}

function deliverTo({ binding, session, runId, invocation }: { readonly binding: RunBinding; readonly session: AttachedSession; readonly runId: string; readonly invocation: FrontendInvocation }): void {
  if (binding.deliverInvocation) binding.deliverInvocation({ runId, invocation });
  else session.deliver(invocation);
}

function createFrontendInvoker(state: ReturnType<typeof createFrontendRegistryState>, newInvocationId: () => string) {
  const { runBindings } = state;
  // `async` so that a routing refusal from `resolveTarget` surfaces as a rejected promise like
  // every other failure here. Throwing synchronously out of a Promise-returning function would
  // make `invoke(...).catch(...)` an uncaught exception for exactly the fail-closed cases this
  // registry exists to report.
  async function invoke({ runId, capabilityId, input }: { readonly runId: string; readonly capabilityId: string; readonly input: Record<string, unknown> }, { signal, toolCallId, onApprovalStateChange }: { readonly toolCallId?: string; readonly signal?: AbortSignal; readonly onApprovalStateChange?: ToolExecutionOptions["onApprovalStateChange"] } = {}
  ): Promise<unknown> {
    const { binding, session: target } = resolveTarget(runId, capabilityId, runBindings);
    const invocationId = newInvocationId();

    return new Promise<unknown>((resolve, reject) => {
      const cancelled = (): Error =>
        new Error(`"${capabilityId}" was cancelled before the frontend answered`);
      const onAbort = (): void => {
        target.pending.delete(invocationId);
        try { target.cancel?.({ invocationId }); } catch { /* A closed channel cannot revive the action. */ }
        onApprovalStateChange?.({ pending: false });
        reject(cancelled());
      };
      const dispose = (): void => signal?.removeEventListener('abort', onAbort);

      if (signal?.aborted) {
        reject(cancelled());
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      target.pending.set(invocationId, { runId, resolve, reject, dispose, ...(toolCallId ? { toolCallId } : {}), ...(onApprovalStateChange ? { onApprovalStateChange } : {}),
        ...(binding.deliverInvocation ? { binding } : {}) });

      try {
        // One destination, and only after the pending record exists so the receiver can claim it at once.
        deliverTo({ binding, session: target, runId, invocation: { invocationId, capabilityId, input } });
      } catch (error) {
        // A dead channel must fail the call rather than leave it pending until the tool times out.
        target.pending.delete(invocationId);
        dispose();
        onApprovalStateChange?.({ pending: false });
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  return invoke;
}

function createFrontendSessionAccess(state: ReturnType<typeof createFrontendRegistryState>) {
  const { sessions, runBindings, bindTokens } = state;
  function progress({ sessionId, invocationId, pending, decision }: { sessionId: string; invocationId: string; pending: boolean; decision?: ToolApprovalDecision }): boolean {
    const entry = sessions.get(sessionId)?.pending.get(invocationId);
    if (!entry) return false;
    // Only the first outcome following a real wait is recorded; replayed frames are observation-free.
    const settledDecision = entry.approvalPending && !pending ? decision : undefined;
    if (settledDecision) entry.approvalRecorded = true;
    entry.approvalPending = pending && !entry.approvalRecorded;
    entry.onApprovalStateChange?.({ pending, ...(settledDecision ? { decision: settledDecision } : {}) });
    return true;
  }

  function settle({ sessionId, invocationId, outcome }: { readonly sessionId: string; readonly invocationId: string; readonly outcome: FrontendOutcome }): boolean {
    const session = sessions.get(sessionId);
    const entry = session?.pending.get(invocationId);
    if (session === undefined || entry === undefined) return false;
    // Opted-in results settle only after a claim: a result for an invocation nobody began came from
    // an effect that was never permitted (or a forged answer), so it must not resolve the tool call.
    if (entry.binding && !entry.begun) return false;
    session.pending.delete(invocationId);
    entry.dispose();
    entry.onApprovalStateChange?.({ pending: false });
    if (outcome.ok) entry.resolve(outcome.output);
    else if (outcome.onRefusal) {
      // Only daemon-authored validation messages may cross the model-safe boundary.
      entry.reject(new ToolInputError({ message: outcome.message }));
      outcome.onRefusal(entry.toolCallId ?? invocationId);
    } else entry.reject(new Error(outcome.message));
    return true;
  }

  function sessionFor({ runId }: { readonly runId: string }): FrontendSessionDescriptor | undefined {
    return runBindings.get(runId)?.session?.descriptor;
  }

  function capabilitiesFor({ runId }: { readonly runId: string }): readonly string[] {
    return sessionFor({ runId: runId })?.capabilities ?? [];
  }

  function ownsSession({ sessionId, owner, bindToken }: { sessionId: string; owner: FrontendSessionOwner; bindToken: string }): boolean {
    return bindTokens.get(bindToken) === sessionId && sameFrontendOwner({ expected: sessions.get(sessionId)?.descriptor.owner, actual: owner });
  }
  function sessionRefusal({ sessionId, bindToken }: { sessionId: string; bindToken: string }): 'bind-token' | 'owner' {
    return bindTokens.get(bindToken) === sessionId ? 'owner' : 'bind-token';
  }
  return { progress, settle, sessionFor, capabilitiesFor, ownsSession, sessionRefusal,
    begin: ({ runId, invocationId, owner }: { runId: string; invocationId: string; owner: FrontendSessionOwner }, _optional: Record<string, never> = {}): boolean => {
      const session = runBindings.get(runId)?.session;
      if (!session || !sameFrontendOwner({ expected: session.descriptor.owner, actual: owner })) return false;
      return begin({ state, session, runId, invocationId });
    },
  };
}

/**
 * Creates an in-memory registry of attached surfaces.
 *
 * State is per-process and intentionally not persisted: an attached surface is a live connection,
 * so it cannot outlive the process that holds it, and a restart correctly presents as "nothing
 * attached" rather than as a stale route to a tab that is long gone.
 *
 * @complexity `attach` checks O(s × k) session/quota keys and O(b + p) on resume;
 * `detach` is O(p + b) in pending invocations and bound runs. Other addressing operations are O(1).
 */
export function createFrontendSessionRegistry(requiredArgs: Record<string, never>, optionalArgs: Pick<CreateFrontendSessionRegistryOptions, "newInvocationId" | "newBindToken" | "maxSessions" | "maxSessionsPerKey"> = {}
): FrontendSessionRegistry {
  const options: CreateFrontendSessionRegistryOptions = { ...requiredArgs, ...optionalArgs };
  const newInvocationId = options.newInvocationId ?? randomUUID;
  const newBindToken = options.newBindToken ?? randomUUID;
  const state = createFrontendRegistryState();
  const attach = createSessionAttachment(state, options, newBindToken);
  const { bindRun, bindRunByToken } = createRunBindings(state);
  const invoke = createFrontendInvoker(state, newInvocationId);
  const { settle, progress, capabilitiesFor, sessionFor, ownsSession, sessionRefusal, begin } = createFrontendSessionAccess(state);

  return { attach, bindRun, bindRunByToken, invoke, settle, progress, capabilitiesFor, sessionFor, ownsSession, sessionRefusal, begin };
}
