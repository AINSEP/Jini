/**
 * @file Which scope one call belongs to. A host that shares one tool registry between several scopes
 * cannot bind a scope at registration, so it is resolved per call: an explicit `pluginScope` wins
 * (background reads have their own run), otherwise the host's `scopeFor` answers from the run and
 * principal. No scope means the workspace switch alone decides.
 */
import type { Principal, RunRef } from '@jini-ai/core';

/** The host's answer for one run; `undefined` means the call belongs to no scope. */
export type AgentPluginScopeResolver = (
  required: { readonly run: RunRef; readonly principal: Principal },
) => string | undefined | Promise<string | undefined>;

/** What a caller knows about one call. */
export interface AgentPluginScopeContext {
  readonly run?: RunRef | undefined;
  readonly principal?: Principal | undefined;
  readonly pluginScope?: string | undefined;
}

/**
 * @throws {Error} A resolver is configured but the call carries no run and principal to ask it
 * about, or the resolver itself failed. Callers deny on any throw; neither case means "no scope".
 */
export async function resolvePluginScope(
  { context, scopeFor }: { readonly context: AgentPluginScopeContext; readonly scopeFor: AgentPluginScopeResolver | undefined },
): Promise<string | undefined> {
  const { run, principal, pluginScope } = context;
  if (pluginScope !== undefined || scopeFor === undefined) return pluginScope;
  if (run === undefined || principal === undefined) throw new Error('[agent-plugins] the plugin scope could not be resolved: this call has no run and principal');
  return scopeFor({ run, principal });
}

/** The activation port's scope read. Optional on the port so a host without scopes needs nothing new. */
export interface ScopeActivationReads {
  readonly readScopeDisabledPlugins?: (
    required: { readonly workspaceRoot: string; readonly pluginScope: string },
  ) => Promise<ReadonlySet<string>>;
}

/**
 * The plugins switched off for `pluginScope`, or none when there is no scope.
 *
 * @throws {Error} A scope is given but the port cannot read scope records, or the read fails.
 */
export async function readScopeOffPlugins(
  { activations, workspaceRoot, pluginScope }: { readonly activations: ScopeActivationReads; readonly workspaceRoot: string; readonly pluginScope: string | undefined },
): Promise<ReadonlySet<string>> {
  if (pluginScope === undefined) return new Set();
  if (activations.readScopeDisabledPlugins === undefined) throw new Error('[agent-plugins] a plugin scope was given but the activations port cannot read scope records');
  return activations.readScopeDisabledPlugins({ workspaceRoot, pluginScope });
}
