/**
 * @module frontend-control
 *
 * Assembles the three halves of agent-driven frontend control into one thing a host can wire up as
 * a config entry rather than a checklist.
 *
 * The parts already existed and none of them composed: `@jini-ai/daemon`'s `FrontendSessionRegistry`
 * addresses a run to a surface, this package's own frontend-session routes carry invocations to a
 * browser and answers back, and `createFrontendCapabilityRegistrations` projects a manifest into
 * gated tools. A host had to construct all three, keep them consistent, and remember to bind a run
 * when it started. Every one of those is a chance to get it subtly wrong, and one of them —
 * binding — is a security decision.
 *
 * **Moved here from `@jini-ai/server` (2026-07-31).** It never needed that package: its real
 * dependencies are `core`, `daemon`, `express` and this module's own siblings, all of which
 * `http-kit` already has. The only thing pinning it there was a *type-only* import of
 * `LocalNodeHttpExtension` — so a helper any Express host could use sat behind a package that also
 * pulls in `@jini-ai/sidecar` and `better-sqlite3`. The reference implementation hit exactly this
 * and hand-reimplemented the composition instead. `@jini-ai/server` re-exports it, so existing
 * imports keep working.
 *
 * **This facade never returns the registry**, and that is its most important property. The
 * registry's `invoke` executes a capability on a real user's screen with no policy check, no
 * confirmation, no timeout, and no audit record — it is safe only because the sole thing that can
 * reach it is a `ToolHandler` that `ToolExecutor` already gated. Handing a host the registry so it
 * could "wire something custom" would hand it a bypass, and a bypass that exists gets used. The
 * host gets a route list, a set of registrations, and a bind hook; none of them can execute a
 * capability directly.
 *
 * **The bind token is not a field on the run DTO.** A run is a neutral kernel noun and a browser
 * surface is not; putting `frontendBindToken` on `RunCreateRequest` would push a browser concept
 * into a protocol every consumer shares, to serve one transport. Instead the host supplies
 * {@link CreateFrontendControlOptions.resolveBindToken}, which reads the token out of whatever
 * envelope that host already uses — `contextRef` is an opaque host blob precisely so hosts can put
 * their own metadata in it. The engine stays neutral and the host keeps one place to look.
 */
import { NO_TAB_DENIAL, setDenialExplanation, setLiveContract } from '../denial-explanations.js';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { coversCapability, type FrontendInvocationDelivery, type FrontendSessionOwner, type FrontendSessionRegistry } from '../frontend-session-registry.js';
import type { FrontendSessionsHttpDeps } from './frontend-sessions.js';
import type { ToolDescriptor, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import {
  createFrontendCapabilityRegistrations,
  createFrontendSessionRegistry,
  type FrontendCapabilitySpec,
} from '../index.js';

import type { DaemonRouteHost } from './route-host.js';
import type { DaemonRoute } from './route-table.js';
import { frontendSessionRoutes } from './frontend-sessions.js';
import type { RunCreateRequest, RunStartContext, RunStartHandler } from './runs.js';

export interface FrontendBindErrorContext {
  readonly runId: string;
  readonly error: unknown;
}

export interface CreateFrontendControlOptions {
  /**
   * The capabilities to expose. `@jini-ai/agentic`'s `PAGE_CAPABILITIES` and `@jini-ai/chat/core`'s
   * `CHAT_CAPABILITIES` satisfy this structurally — the engine never imports that vocabulary
   * (see `frontend-capability-tools.ts`'s module doc for why the edge points one way).
   */
  readonly capabilities: readonly FrontendCapabilitySpec[];
  /** Ends an owned session whose client never disconnects. Required: the host owns timers (a Node host passes one that `unref`s its `setTimeout`). */
  readonly setTimer: FrontendSessionsHttpDeps['setTimer'];
  readonly session?: Pick<FrontendSessionsHttpDeps, 'routePrefix' | 'resolveOwner' | 'sessionTtlMs' | 'resolveCapacityKeys'> & { readonly maxSessions?: number; readonly maxSessionsPerKey?: number };
  /**
   * Reads this run's bind token out of the host's own run request, or returns `undefined` when the
   * run has no originating surface.
   *
   * Required, and deliberately not defaulted. A default would have to guess where a host keeps the
   * token, and guessing wrong fails *open* in the confusing direction: the run starts, the agent
   * gets its tools, and every page call fails later with "no frontend is bound" — a symptom that
   * looks like a browser problem and is actually a config one.
   *
   * Returning `undefined` is normal, not an error. A run started from a CLI has no surface, and
   * capabilities whose `surface` is `'server'` do not need one.
   */
  readonly resolveBindToken: (requiredArgs: { readonly request: RunCreateRequest }) => string | undefined;
  /** Authenticated owner of a run's originating surface when session ownership is enabled. */
  readonly resolveBindOwner?: (required: { readonly request: RunCreateRequest }) => FrontendSessionOwner | undefined;
  /** Defaults to allowing every call; `@jini-ai/daemon`'s `denyAllFrontendCapabilityPolicy` switches page actions off. */
  readonly policy?: ToolPolicy;
  /** Set true to ask before a relayed chat agent, model, or reasoning change. Defaults to false. */
  readonly requireAgentSelectionConfirmation?: boolean;
  /** Applied to every registration. Frontend output is untrusted page text; bound it. */
  readonly maxOutputBytes?: number;
  /**
   * Host-owned sink for a bind failure. Defaults to `console.error`.
   *
   * A failed bind does not fail the run. The run is still legitimate — the agent simply cannot
   * drive the page, and every capability call it makes will say so by name. Killing a run because
   * one optional channel could not be established would turn a degraded session into no session.
   */
  readonly onBindError?: (context: FrontendBindErrorContext) => void;
}

export interface FrontendControl {
  begin(required: { runId: string; invocationId: string; owner: FrontendSessionOwner }, optional?: Record<string, never>): boolean;
  /**
   * Whether a live frontend session is currently bound to `runId`. Read-only: it never attaches,
   * binds or releases anything. A host uses it to advertise frontend tools only to runs that have
   * a browser tab attached, instead of offering capabilities that would fail the moment they were
   * called.
   *
   * False once the surface detached or its session expired, because the registry drops the run's
   * binding with it.
   */
  hasAttachedSession(required: { readonly runId: string }, optional?: Record<string, never>): boolean;
  /** Live capability check for host tool admission. The tool's authorization and approval still apply. */
  advertisesTool(required: { readonly runId: string; readonly toolId: string }, optional?: Record<string, never>): boolean;
  /**
   * Request-lifetime binding for hosts without daemon runs; release in finally and on cancel.
   * `deliverInvocation` opts this one run into run-specific delivery (see the registry's
   * `FrontendInvocationDelivery`). It needs the session owner hook, because only the owner-gated
   * `begin` route can claim such an invocation; without one the bind is refused.
   */
  bindRequest(required: { runId: string; bindToken: string; owner: FrontendSessionOwner; signal: AbortSignal }, optional?: { readonly deliverInvocation?: FrontendInvocationDelivery }): () => void;
  /**
   * The frontend-session stream and response routes, as data. A host mounts the list on its own
   * server (`mountRoutes` on a Node preset) with the host it built.
   */
  readonly routes: (required: { readonly host: DaemonRouteHost }, optional?: Record<string, never>) => DaemonRoute[];
  /** One gated tool per capability, plus a batch coordinator for page tools. Pass in `toolRegistrations`. */
  readonly toolRegistrations: readonly ToolRegistration[];
  /**
   * Binds each starting run to the surface that originated it, and releases the binding when the
   * run reaches a terminal state so a long-lived tab does not accumulate dead bindings.
   *
   * Compose it with whatever the host already does on run start — this hook only binds, it never
   * executes anything:
   *
   * ```ts
   * onRunStarted: (context) => {
   *   frontend.bindOnStarted(context);
   *   void startMyAgent(context);
   * }
   * ```
   */
  readonly bindOnStarted: RunStartHandler;
}

function defaultBindErrorSink(context: FrontendBindErrorContext): void {
  createConsoleLogger({ prefix: '' }).error({ message: `[@jini-ai/server] could not bind run "${context.runId}" to a frontend surface` }, { error: context.error });
}

/** The run-start hook of {@link createFrontendControl}: binds a starting run to its surface, never failing the run. */
function createBindOnStarted({ registry, options }: { readonly registry: FrontendSessionRegistry; readonly options: Pick<CreateFrontendControlOptions, 'resolveBindToken' | 'resolveBindOwner'> & { readonly onBindError: (context: FrontendBindErrorContext) => void } }): RunStartHandler {
  /**
   * The error boundary the `onBindError` contract actually needs. A `RunStartHandler` throwing is
   * not a no-op: the daemon HTTP run-start route catches it, marks the run `failed` and answers
   * 500 — so anything inside this hook that can throw can produce exactly the killed run that
   * contract promises never to cause. `resolveBindToken` is host-supplied and reads an opaque host
   * blob (a `JSON.parse` away from throwing), and the sink itself is host-supplied too. A sink that
   * throws leaves nowhere left to report, so that one is swallowed rather than escalated.
   */
  const reportBindError = (context: FrontendBindErrorContext): void => {
    try {
      options.onBindError(context);
    } catch {
      // Deliberately terminal: the reporting channel is what failed.
    }
  };

  const bindOnStarted: RunStartHandler = ({ request, run, lifecycle }: RunStartContext) => {
    let bindToken: string | undefined;
    try {
      bindToken = options.resolveBindToken({ request });
    } catch (error) {
      reportBindError({ runId: run.id, error });
      return;
    }
    // An empty or non-string value from a parsed request is no token, not a stale one.
    if (typeof bindToken !== 'string' || bindToken === '') return;

    let release: () => void;
    try {
      const owner = options.resolveBindOwner?.({ request });
      release = registry.bindRunByToken({ runId: run.id, bindToken, ...(owner ? { owner } : {}) });
    } catch (error) {
      reportBindError({ runId: run.id, error });
      return;
    }

    // Release on terminal so a tab that outlives many runs does not accumulate bindings for runs
    // that ended. `waitForTerminal` rejecting is itself a reason to release, not to keep waiting,
    // so both paths run it — and the whole chain is swallowed, because a bookkeeping failure must
    // never surface as an unhandled rejection that takes the process down.
    void lifecycle
      .waitForTerminal({ runId: run.id })
      .then(release, release)
      .catch(() => undefined);
  };
  return bindOnStarted;
}

/** Request-lifetime binding for hosts without daemon runs. */
function createBindRequest({ registry, session }: { readonly registry: FrontendSessionRegistry; readonly session: CreateFrontendControlOptions['session'] }): FrontendControl['bindRequest'] {
  const ownerGated = session?.resolveOwner !== undefined;
  const bindRequest: FrontendControl['bindRequest'] = ({ runId, bindToken, owner, signal }, { deliverInvocation } = {}) => {
    if (signal.aborted) throw new Error('Frontend request cancelled');
    // Without the owner gate there is no begin route, so an opted-in invocation could never be
    // claimed and its result never accepted. Refuse up front instead of failing every call later.
    if (deliverInvocation && !ownerGated) throw new Error('Run-specific frontend delivery needs an owner hook');
    const unbind = registry.bindRunByToken({ runId, bindToken, owner }, deliverInvocation ? { deliverInvocation } : {});
    const release = () => { signal.removeEventListener('abort', release); unbind(); };
    signal.addEventListener('abort', release, { once: true });
    return release;
  };
  return bindRequest;
}

/**
 * Builds the frontend-control bundle.
 *
 * @param options - Capabilities to expose, how to find the bind token, and the gate to apply.
 * @returns A route list, tool registrations, and a run-start bind hook — never the registry.
 * @throws Never at construction. A duplicate capability id throws later, when the registrations are
 * registered, naming the id (`ToolRegistry.register`'s own error).
 *
 * @complexity O(n) in `capabilities`.
 */
function createFrontendToolAvailability(registry: FrontendSessionRegistry, capabilities: readonly FrontendCapabilitySpec[]): FrontendControl['advertisesTool'] {
  const manifest = new Map(capabilities.map(capability => [capability.id, capability]));
  const batchSteps = capabilities.filter(({ id }) => id.startsWith('page.') && id !== 'page.batch' && id !== 'page.approval');
  return ({ runId, toolId }) => {
    const claims = registry.capabilitiesFor({ runId });
    const supports = ({ id, requiresFrontendApproval }: FrontendCapabilitySpec) =>
      coversCapability(claims, id) && (!requiresFrontendApproval || claims.includes('page.approval'));
    const capability = manifest.get(toolId);
    // A daemon-created batch is executable on the daemon whenever at least one nested page tool is available.
    if (toolId === 'page.batch' && capability === undefined) return batchSteps.some(supports);
    return capability !== undefined && toolId !== 'page.approval' && supports(capability);
  };
}

const NOT_OFFERED = 'The attached browser tab does not offer this page action. This is not a permission refusal: ask the person to open the page that has it, or use another tool.';

/**
 * The batch contract discovery shows one run: only step tools its surface can serve. An example
 * naming another tool is left out, so discovery never offers what a step would be refused for.
 * @complexity O(n) in step ids.
 */
function pageBatchContract(
  { descriptor, offers }: { descriptor: ToolDescriptor; offers: (required: { toolId: string }) => boolean },
  _optional = {},
): Pick<ToolDescriptor, 'inputSchema' | 'inputExample'> {
  const schema = structuredClone(descriptor.inputSchema) as { properties: { steps: { items: { properties: { toolId: { enum: string[] } } } } } };
  const toolId = schema.properties.steps.items.properties.toolId;
  toolId.enum = toolId.enum.filter(id => offers({ toolId: id }));
  const example = descriptor.inputExample as { steps: { toolId: string }[] } | undefined;
  return {
    inputSchema: schema,
    ...(example?.steps.every(step => offers({ toolId: step.toolId })) ? { inputExample: descriptor.inputExample! } : {}),
  };
}

/** A policy denial only says `'deny'`; say when the real reason is a missing tab or action. */
function explainUnavailableTools(
  { toolRegistrations, advertisesTool, hasAttachedSession }:
  Pick<FrontendControl, 'toolRegistrations' | 'advertisesTool' | 'hasAttachedSession'>,
  { capabilities }: Partial<Pick<CreateFrontendControlOptions, 'capabilities'>> = {},
): void {
  for (const { descriptor } of toolRegistrations) {
    // Only the batch this package adds names other tools in its arguments.
    if (descriptor.id === 'page.batch' && !capabilities?.some(({ id }) => id === descriptor.id)) {
      setLiveContract({ descriptor, publish: ({ run }) => pageBatchContract({ descriptor,
        offers: ({ toolId }) => advertisesTool({ runId: run.id, toolId }) }) });
    }
    setDenialExplanation({ descriptor, explain: ({ run }) => advertisesTool({ runId: run.id, toolId: descriptor.id })
      ? undefined
      : { errorCode: 'TOOL_OPERATION_DENIED', error: hasAttachedSession({ runId: run.id }) ? NOT_OFFERED : NO_TAB_DENIAL } });
  }
}

export function createFrontendControl(requiredArgs: Omit<CreateFrontendControlOptions, 'policy' | 'maxOutputBytes' | 'onBindError' | 'requireAgentSelectionConfirmation'>, optionalArgs: Pick<CreateFrontendControlOptions, 'policy' | 'maxOutputBytes' | 'onBindError' | 'requireAgentSelectionConfirmation'> = {}): FrontendControl {
  const options = { ...requiredArgs, ...optionalArgs };
  // Closed over, never exposed. See the module doc: reaching this is reaching an ungated `invoke`.
  const registry = createFrontendSessionRegistry({}, {
    ...(options.session?.maxSessions !== undefined ? { maxSessions: options.session.maxSessions } : {}),
    ...(options.session?.maxSessionsPerKey !== undefined ? { maxSessionsPerKey: options.session.maxSessionsPerKey } : {}),
  });
  const onBindError = options.onBindError ?? defaultBindErrorSink;
  const advertisesTool = createFrontendToolAvailability(registry, options.capabilities);

  const toolRegistrations = createFrontendCapabilityRegistrations({
    registry,
    capabilities: options.capabilities,
  }, {
    policy: {
      authorize: ctx => {
        // Missing live capability must fail before asking for confirmation or invoking the surface.
        if (!ctx.run || !advertisesTool({ runId: ctx.run.id, toolId: ctx.tool.id })) return 'deny';
        return options.policy?.authorize(ctx) ?? 'allow';
      },
    },
    ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    // Preserve the registration default when the host has no setting for this action.
    ...(options.requireAgentSelectionConfirmation === undefined ? {} : {
      requireAgentSelectionConfirmation: options.requireAgentSelectionConfirmation,
    }),
  });

  const routes: FrontendControl['routes'] = ({ host }) => frontendSessionRoutes({
    deps: { registry, ...options.session, setTimer: options.setTimer, allowedCapabilities: options.capabilities.map(c => c.id) }, host,
  });

  const bindOnStarted = createBindOnStarted({ registry, options: { ...options, onBindError } });
  const bindRequest = createBindRequest({ registry, session: options.session });
  // The registry's own liveness rule: a run's binding exists only while the surface serving it is
  // attached, so asking for the bound session is asking whether one is live.
  const hasAttachedSession: FrontendControl['hasAttachedSession'] = ({ runId }) => registry.sessionFor({ runId }) !== undefined;
  explainUnavailableTools({ toolRegistrations, advertisesTool, hasAttachedSession }, { capabilities: options.capabilities });
  return { routes, toolRegistrations, bindOnStarted, bindRequest, begin: registry.begin, hasAttachedSession, advertisesTool };
}
