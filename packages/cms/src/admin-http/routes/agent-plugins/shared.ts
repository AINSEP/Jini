import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { ClientFacingError, type JsonRouteAuthorize, type JsonRouteAuthorizeScope } from "@jini-ai/core/contracts/server";
import { RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import { clientFacingRefusalBody, rejectClientFacing } from "../../../core/client-facing-refusal.js";

import type { AgentPluginRowCandidate } from "../../http/agent-plugins.js";

/** @file Shared guards and host-collaborator types for the `agent-plugins` admin route specs. */

/** The principal fields these routes read: only the id, as the activation record's actor. */
export interface AgentPluginRoutePrincipal { id: string }

/** The host's installed-plugin read model (one source of truth with the assistant's plugin search tool). */
export type AgentPluginCandidatesLoader = (required?: Record<string, never>, optional?: Record<string, never>) => Promise<readonly AgentPluginRowCandidate[]>;

/** The entity type a by-id check names; the hand-written set-enabled route passed this same value. */
const AGENT_PLUGIN_ENTITY_TYPE = "agent-plugin";

/**
 * Asks the host for one `admin.plugins.*` permission. A by-id route names the plugin
 * (`entityType: "agent-plugin"` plus `entityId`), as the hand-written set-enabled route did.
 *
 * An id-free route (list, files) named NO entity type in its hand-written form, but the port's
 * contract requires a string, so it sends the placeholder `""`. That placeholder is NOT inert: a
 * policy row may carry an empty resource type, which `""` would match where an absent type cannot.
 * The host's binding for these id-free mounts must therefore drop `entityType` before its
 * authorizer sees it (the host's id-free port binding). Naming
 * `"agent-plugin"` here instead would newly admit a grant scoped to that type.
 * A mount without an authorizer is a wiring bug, not a caller error, so it fails closed.
 * @complexity O(1) plus the injected authorizer.
 */
export async function authorizeAgentPlugins(
  { authorize, permission }: { authorize: JsonRouteAuthorize | undefined; permission: string },
  optional: JsonRouteAuthorizeScope = {},
): Promise<void> {
  if (!authorize) throw new Error("agent-plugins admin route has no authorizer");
  if (optional.entityId === undefined) { await authorize({ permission, entityType: "" }); return; }
  await authorize({ permission, entityType: AGENT_PLUGIN_ENTITY_TYPE }, { entityId: optional.entityId });
}

/** The authenticated principal's id, recorded as the activation's actor. @complexity O(1). */
export function agentPluginActorId({ context }: { context: AgentPluginRoutePrincipal | undefined }, _optional: Record<string, never> = {}): string {
  if (!context) throw new Error("agent-plugins admin route has no authenticated principal");
  return context.id;
}

/** The `:pluginId` path segment; Express always fills it, the `?? ""` mirrors the host's own read. @complexity O(1). */
export function pluginIdParam({ params }: { params: Record<string, string | undefined> }, _optional: Record<string, never> = {}): string {
  return String(params.pluginId ?? "");
}

/** A lifecycle error that carries its own stable code and a plain, path-free message. */
interface AgentPluginCodedError { readonly message: string; readonly code: string }

/**
 * The host's error classes set-enabled maps, as `instanceof` predicates bound by the registrar from
 * the real classes (they live in packages this one may not depend on, and in the host itself).
 */
export interface AgentPluginSetEnabledErrorPredicates {
  /** The roster change would lower a running tool's access and could not be applied (503). */
  readonly toolAccessLowering: (error: unknown) => error is AgentPluginCodedError;
  readonly hostIncompatible: (error: unknown) => error is AgentPluginCodedError;
  readonly update: (error: unknown) => error is AgentPluginCodedError;
  /** @deprecated Only for hosts that still refuse enabling a plugin as not ready; leave it out otherwise. */
  readonly notReady?: (error: unknown) => error is AgentPluginCodedError;
  readonly linked: (error: unknown) => error is AgentPluginCodedError & { readonly providerPluginId: string };
  readonly notInstalled: (error: unknown) => error is Error;
  readonly activationsUnreadable: (error: unknown) => error is Error;
  readonly activationsBusy: (error: unknown) => error is Error;
}

/**
 * The host's fixed, path-free text for the two activation-record faults (host copy: it names the
 * host's own processes and repair story, so the host owns it).
 */
export interface AgentPluginSetEnabledCopy { readonly activationsUnreadable: string; readonly activationsBusy: string }

/** The two set-enabled refusals whose real cause (it may name host paths) stays server-side. */
type AgentPluginSetEnabledHostFault = "activationsUnreadable" | "activationsBusy";

/**
 * The structured facts set-enabled reports for a host-fault refusal. The host owns the log label
 * and message format; this package only says what happened.
 */
interface AgentPluginSetEnabledRefusalDiagnostic {
  readonly pluginId: string;
  readonly refusal: AgentPluginSetEnabledHostFault;
  /**
   * Previously the caught error's own message, for the server log only (never the response body).
   * This field now carries recovery copy with the same reference as the response.
   */
  readonly causeMessage: string;
}

/** The host's sink for {@link AgentPluginSetEnabledRefusalDiagnostic}s (the host formats and logs them). */
export type AgentPluginSetEnabledDiagnosticSink = (required: AgentPluginSetEnabledRefusalDiagnostic) => void;

/** Activation-store failures never expose host paths; only the diagnostic sink receives the cause. */
function rejectActivationFault(
  { error, pluginId, isError, diagnose, copy }: {
    error: unknown; pluginId: string; isError: AgentPluginSetEnabledErrorPredicates; diagnose: AgentPluginSetEnabledDiagnosticSink; copy: AgentPluginSetEnabledCopy;
  },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): never {
  const refusal = isError.activationsUnreadable(error) ? "activationsUnreadable"
    : isError.activationsBusy(error) ? "activationsBusy" : undefined;
  if (!refusal) throw error;
  const message = pluginActivationCopy({ failure: error, message: copy[refusal] }, { reporter });
  diagnose({ pluginId, refusal, causeMessage: message });
  const code = refusal === "activationsUnreadable" ? "AGENT_PLUGIN_ACTIVATIONS_UNREADABLE" : "AGENT_PLUGIN_ACTIVATIONS_BUSY";
  throw new RouteRefusalError({ status: 409, body: { error: message, code } });
}

/** Ordered first-match refusals; the independent installed check catches removal after the initial read. */
export function rejectSetEnabledError(
  { error, pluginId, isError, diagnose, copy }: {
    error: unknown; pluginId: string; isError: AgentPluginSetEnabledErrorPredicates; diagnose: AgentPluginSetEnabledDiagnosticSink; copy: AgentPluginSetEnabledCopy;
  },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): never {
  // The lifecycle owner's typed refusals carry caller-safe messages: answered as-is, never recorded.
  // A 503 is a server-side failure: fixed copy and an incident reference, as for any 5xx.
  if (isError.toolAccessLowering(error)) throw new RouteRefusalError({ status: 503, body: { error: pluginActivationCopy({ failure: error, message: "Could not reduce this plugin's tool access. Try turning it off again." }, { reporter }), code: error.code } });
  if (isError.hostIncompatible(error) || isError.update(error) || isError.notReady?.(error)) {
    const refusal = new ClientFacingError({ apiError: { code: error.code, message: error.message } });
    throw new RouteRefusalError({ status: 409, body: { code: refusal.apiError.code, ...clientFacingRefusalBody({ refusal }, { includeCode: false }) } });
  }
  if (isError.linked(error)) {
    const refusal = new ClientFacingError({ apiError: { code: error.code, message: error.message } });
    throw new RouteRefusalError({ status: 409, body: { code: refusal.apiError.code, ...clientFacingRefusalBody({ refusal }, { includeCode: false }), providerPluginId: error.providerPluginId } });
  }
  if (isError.notInstalled(error)) rejectClientFacing({ status: 404, refusal: new ClientFacingError({ apiError: { code: "AGENT_PLUGIN_NOT_FOUND", message: error.message } }) });
  return rejectActivationFault({ error, pluginId, isError, diagnose, copy }, { reporter });
}

function pluginActivationCopy({ failure, message }: { failure: unknown; message: string },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): string {
  return recordFailureCopy({ error: failure, operation: "agent-plugin.activation", step: "Change plugin activation", message }, { reporter });
}
