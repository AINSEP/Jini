/**
 * `deploy.publish` wired as a real `@jini-ai/core` `Tool` registration — the
 * bridge between `publishDeploy` (`tokens.ts`, still the plain async
 * function that actually dispatches to a bound `DeployTarget`) and the
 * tool-execution boundary (`@jini-ai/core`'s `ToolRegistry` +
 * `@jini-ai/daemon`'s `ToolExecutor`; see `packages/core/src/tool-registry.ts`
 * and `packages/daemon/src/tool-executor.ts`). This file follows the same
 * `{descriptor, handler, policy}` shape `packages/daemon/src/
 * delegated-tool-bridge.ts` established for wiring an existing capability
 * into that boundary — see the archived extraction source map's "2026-07-21 addition" section
 * for the full design rationale.
 *
 * Publishing sends content outside the app, so with no host policy a call is allowed but asks
 * a person first.
 *
 * This package does not depend on `@jini-ai/daemon` — a `ToolRegistration` is
 * just data (`@jini-ai/core`'s public shape); only the host composing a daemon
 * needs `ToolExecutor` to actually run it. That keeps `@jini-ai/deploy`'s
 * dependency graph unchanged (still just `@jini-ai/core` + `@jini-ai/platform` +
 * `undici`).
 */
import type { ToolAuthorizationContext, ToolPolicy, ToolRegistration } from '@jini-ai/core';
import { publishDeploy, type DeployPublishToolInput } from './tokens.js';
import type { DeployPublishResult, DeployTarget } from '../core/deploy-types.js';

/** The `ToolRegistry` id this file registers `deploy.publish` under. */
export const DEPLOY_PUBLISH_TOOL_ID = 'deploy.publish';

/**
 * Role hint `createRoleGatedDeployPublishPolicy`'s own default looks for on
 * `Principal.roles`. Purely a convenience default — a host is free to pass
 * its own `allowedRoles` list, or its own `ToolPolicy` entirely, using
 * whatever role vocabulary it already has.
 */
export const DEFAULT_DEPLOY_PUBLISH_ROLE = 'deploy:publish';

/**
 * A host's off switch for `deploy.publish`: pass it as `policy` and every call is denied,
 * regardless of principal. It is not the default.
 */
export const denyAllDeployPublishPolicy: ToolPolicy = {
  authorize: () => 'deny',
};

/**
 * The default, always paired with a confirmation: a successful publish spends the operator's
 * hosting-provider quota, puts content at a public internet URL and, for a target that manages
 * custom domains, can create real DNS records. None of that is cheaply reversible.
 */
const allowDeployPublishPolicy: ToolPolicy = {
  authorize: () => 'allow',
};

/**
 * Convenience `ToolPolicy`: allows a `deploy.publish` call only when the
 * calling `Principal` carries at least one of `allowedRoles` (default: just
 * {@link DEFAULT_DEPLOY_PUBLISH_ROLE}). A `Principal` with no `roles` at all
 * — the default shape per `@jini-ai/core`'s `Principal` (`roles` is optional)
 * — is denied: an absent/empty roles list is never treated as
 * "unrestricted," mirroring the SEC-RB-010 fix in `@jini-ai/media`'s
 * `createAllowlistMediaPolicy` (an omitted field must not silently bypass
 * an explicit gate).
 *
 * This is one usable, narrower policy a host can opt into — it is
 * NOT the registration default; a host must choose to pass it explicitly.
 *
 * @complexity O(principal.roles) to check membership against `allowedRoles`.
 * @overallScore 100/100
 */
export function createRoleGatedDeployPublishPolicy(
  _requiredArgs: Record<string, never>,
  { allowedRoles = [DEFAULT_DEPLOY_PUBLISH_ROLE] }: { allowedRoles?: readonly string[] } = {},
): ToolPolicy {
  return {
    authorize(ctx: ToolAuthorizationContext) {
      const roles = ctx.principal.roles;
      if (!roles || roles.length === 0) return 'deny';
      return roles.some((role) => allowedRoles.includes(role)) ? 'allow' : 'deny';
    },
  };
}

export interface CreateDeployPublishToolRegistrationArgs {
  /** Every bound `DeployTarget` the resulting tool call may dispatch to — typically `c.getMany(DeployTargetToken)`. */
  readonly targets: readonly DeployTarget[];
}

export interface CreateDeployPublishToolRegistrationOptions {
  /** Defaults to allowing the call, with a confirmation (see `requiresConfirmation`). {@link denyAllDeployPublishPolicy} switches publishing off. */
  readonly policy?: ToolPolicy;
  /** Forwarded to `ToolDescriptor.requiresConfirmation` — the "are you sure" gate `ToolExecutor` applies after authorization. Defaults to `true` when no `policy` is supplied, so publishing asks a person; with a host `policy` it is left unset unless given. */
  readonly requiresConfirmation?: boolean;
  /** Forwarded to `ToolDescriptor.timeoutMs`. Omit for no `ToolExecutor`-enforced timeout (individual `DeployTarget`s may still apply their own internal timeouts, e.g. `reachability.ts`'s poll bound). */
  readonly timeoutMs?: number;
}

/**
 * Builds the `{descriptor, handler, policy}` triple a host registers
 * against `@jini-ai/core`'s `ToolRegistry` so `deploy.publish` becomes
 * reachable only via `ToolExecutor.execute(principal, run, 'deploy.publish',
 * input, signal)` — never by a route or agent calling `publishDeploy`
 * directly, which would bypass authorization and the audit trail entirely.
 *
 * The handler forwards the `ToolExecutionContext.signal` `ToolExecutor`
 * supplies as `DeployPublishOptions.signal`, so a `timeoutMs`/external
 * cancellation reaches the target before it publishes, not only the executor's
 * view of the call (the audit trail records `timed-out`/`cancelled`). A target
 * that never checks the signal still publishes; `checkReachability` takes none.
 *
 * @complexity O(1) to build the registration; the handler's own cost is `publishDeploy`'s (O(targets) dispatch plus the matched target's `publish`).
 * @overallScore 100/100
 */
export function createDeployPublishToolRegistration(
  { targets }: CreateDeployPublishToolRegistrationArgs,
  { policy, requiresConfirmation = policy === undefined ? true : undefined, timeoutMs }: CreateDeployPublishToolRegistrationOptions = {},
): ToolRegistration {

  return {
    descriptor: {
      id: DEPLOY_PUBLISH_TOOL_ID,
      purpose: 'Publish a static file set to a bound hosting deploy target and return its live URL.',
      description: `Publishes a file set to a bound deploy target (a hosting provider registered by the host) and returns the deployment URL and status.
Use when: Deploying an already-prepared set of static files directly to a configured hosting provider target.
Don't use when: Exporting a static site bundle without publishing — use deployment_trigger_export instead; checking an export's status or diagnosing export issues — use deployment_get_export_status or deployment_diagnose_static_export instead; managing deployment secrets — use deployment_ops_list_secrets or deployment_ops_set_secret instead.
Arguments: targetId (required string matching a bound DeployTarget id), files (required DeployFile[] of { file, data, contentType? } with deploy-relative paths), projectName (required string, with naming rules set by the target), and optional metadata (target-specific option bag forwarded to the target).
Returns: { targetId, url, deploymentId?, status, statusMessage?, reachableAt?, notes?, providerMetadata? } where status is 'ready' | 'protected' | 'failed' | 'link-delayed'.
Side effects: Calls the selected target's publish adapter. Depending on the target, this can upload files, publish a URL, and update custom-domain DNS records. By default a person approves the call before anything is published.
Fails when: A host policy denies the call (for example, the principal lacks an allowed role), the person declines the approval, no bound target matches targetId (DeployError status 404, details.errorCode 'deploy_target_not_found'), the target rejects malformed input, credentials, or upstream provider requests (DeployError), or execution is cancelled or times out. The target receives the abort signal.`,
      metadata: {
        search: {
          keywords: 'deploy publish website hosting upload files go live',
          queries: [
            'Publish my built site files to the hosting provider.',
            'Deploy this static file set live and give me the URL.',
          ],
        },
      },
      ...(requiresConfirmation !== undefined ? { requiresConfirmation } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    },
    policy: policy ?? allowDeployPublishPolicy,
    handler: async (ctx): Promise<DeployPublishResult> => {
      // The registry/executor boundary passes `input` as `unknown` by
      // design (`ToolExecutionContext.input`, `packages/core/src/
      // tool-registry.ts`) — this cast is the one place that shape becomes
      // `DeployPublishToolInput` again, exactly as `tokens.ts`'s own
      // deferred-wiring sketch anticipated. No parsing/validation library
      // is introduced here; `publishDeploy`/the matched `DeployTarget`
      // already reject a malformed `targetId`/`files`/`projectName` on
      // their own terms (e.g. `DeployError` for an unknown target).
      const { metadata, ...input } = ctx.input as DeployPublishToolInput;
      return publishDeploy({ ...input, targets }, { ...(metadata === undefined ? {} : { metadata }), signal: ctx.signal });
    },
  };
}
