/** Projects executable plugins onto the host's existing ToolRegistry. Metadata/auth are host
 * ports; no separate catalog, executor, permission vocabulary, or approval engine is created. */
import { createToolRegistrationScope, requireInputRecord, ToolInputError, type ToolRegistry, type ToolRegistration, type ToolMetadata, type ToolExecutionContext, type Principal, type RunRef } from '@jini-ai/core';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { pluginToolIdFor, type PluginContributionRegistry } from './contributions.js';
import { type PluginAuthContext, type PluginToolContribution } from '@jini-ai/core/contracts/plugin-sdk';
export interface PluginToolContributionPorts {
  readonly contributions: PluginContributionRegistry;
  /** `pluginScope` is set when `scopeFor` put the call in one; answer false for a plugin that scope switched off. */
  readonly isEnabled: (required: { pluginId: string; pluginScope?: string | undefined }, optional?: Record<string, never>) => Promise<boolean>;
  /** Which plugin scope a call belongs to. Absent, or answering `undefined`: no scope. A throw denies the call. */
  readonly scopeFor?: ((required: { run: RunRef; principal: Principal }) => string | undefined | Promise<string | undefined>) | undefined;
  readonly resolveAuth: (required: { pluginId: string; principalId: string }, optional?: Record<string, never>) => Promise<PluginAuthContext | null>;
  readonly metadata: ToolMetadata;
}
/** How a contributed tool is gated, so a host can pick its approval family. A tool that both
 * deletes and pays is `'destructive'`; a tool with no declared effect is `'write'`. */
export type PluginToolApprovalEffect = 'read' | 'write' | 'destructive' | 'spends-money';

/** The host's approval policy for one built registration, for example a binding of
 * `applyApprovalPolicy`. It must return a registration with the same id. One that shows its own card
 * must remove `requiresConfirmation`, as `applyApprovalPolicy` does; otherwise the executor asks too. */
export type PluginToolApprovalWrapper = (
  required: { registration: ToolRegistration; effect: PluginToolApprovalEffect },
  optional?: Record<string, never>,
) => ToolRegistration;

export interface PluginToolContributionOptions {
  /** Applied to every built registration, including every rebuild after a plugin changes. */
  readonly applyApproval?: PluginToolApprovalWrapper | undefined;
}

function approvalEffectOf({ effect, sideEffects }: PluginToolContribution): PluginToolApprovalEffect {
  if (effect === 'destructive') return effect;
  return sideEffects ?? (effect === 'read' ? 'read' : 'write');
}

/** Deleting and paying always ask a person. The host's approval metadata is re-declared as `'policy'`
 * so a wrapper that asks replaces the executor's gate instead of adding a second card. */
function gatedFields({ effect, host }: { effect: PluginToolApprovalEffect; host: ToolMetadata }) {
  if (effect !== 'destructive' && effect !== 'spends-money') {
    return { requiresConfirmation: host.approval?.confirmation !== 'direct', approval: host.approval };
  }
  const declared = host.approval?.class;
  // `read` and `edit` cards are not asked by class, so paying is declared as an external action.
  const paying = declared === undefined || declared === 'read' || declared === 'edit' ? 'publish' : declared;
  return {
    requiresConfirmation: true,
    approval: { ...host.approval, class: effect === 'destructive' ? 'delete' as const : paying, confirmation: 'policy' as const },
    // A payment card does not warn about deletion, so only a tool that just pays may rely on it.
    ...(effect === 'spends-money' && { spendApprovalConfirms: true as const }),
  };
}

function withApproval({ registration, effect, applyApproval }: { registration: ToolRegistration; effect: PluginToolApprovalEffect; applyApproval: PluginToolApprovalWrapper | undefined }): ToolRegistration {
  if (!applyApproval) return registration;
  const wrapped = applyApproval({ registration, effect });
  // The gate was dropped with no handler to ask in its place: keep the gate.
  const ungated = registration.descriptor.requiresConfirmation && !wrapped.descriptor.requiresConfirmation && wrapped.handler === registration.handler;
  return ungated ? { ...wrapped, descriptor: { ...wrapped.descriptor, requiresConfirmation: true } } : wrapped;
}

/** A scope that cannot be established is off, never "no scope". */
async function enabledForCall({ ports, pluginId, ctx }: { ports: PluginToolContributionPorts; pluginId: string; ctx: Pick<ToolExecutionContext, 'run' | 'principal'> }) {
  if (ports.scopeFor === undefined) return ports.isEnabled({ pluginId });
  try {
    const pluginScope = await ports.scopeFor({ run: ctx.run, principal: ctx.principal });
    return await ports.isEnabled(pluginScope === undefined ? { pluginId } : { pluginId, pluginScope });
  } catch (error) {
    createConsoleLogger({ prefix: '[plugins]' }).warn({ message: `Plugin "${pluginId}" is treated as off: its scope could not be checked.` }, { error });
    return false;
  }
}
function discoveryFields({ purpose, usageNotes, keywords, metadata }: PluginToolContribution, host: ToolMetadata) {
  // Plugin metadata describes the tool. Approval and other policy remain owned by the host.
  const { title, search } = metadata ?? {};
  return {
    ...(purpose === undefined ? {} : { purpose }),
    ...(usageNotes === undefined ? {} : { usageNotes }),
    ...(keywords === undefined ? {} : { keywords }),
    metadata: {
      ...host,
      ...(title === undefined ? {} : { title }),
      ...(search === undefined ? {} : { search: { ...host.search, ...search } }),
    },
  };
}

/** Generation + durable activation are checked before authorization and after confirmation.
 * Arbitrary tier-3 handlers cannot establish read-only safety; the host supplies approval policy. */
export function buildPluginContributionToolRegistrations(required: PluginToolContributionPorts, { applyApproval }: PluginToolContributionOptions = {}): ToolRegistration[] {
  const { contributions } = required;
  return contributions.list({}).flatMap(snapshot => snapshot.tools.map(tool => {
    const active = async (ctx: Pick<ToolExecutionContext, 'run' | 'principal'>) => await enabledForCall({ ports: required, pluginId: snapshot.pluginId, ctx }) && contributions.list({}).includes(snapshot);
    const effect = approvalEffectOf(tool);
    const { approval, ...gate } = gatedFields({ effect, host: required.metadata });
    const metadata = approval === undefined ? required.metadata : { ...required.metadata, approval };
    const registration = {
      descriptor: {
        id: pluginToolIdFor({ pluginId: snapshot.pluginId, name: tool.name }), description: tool.description,
        // A self-declared effect may only add confirmation, never remove it: `read` stays not-read-only.
        inputSchema: tool.inputSchema, readOnly: false,
        ...(tool.sideEffects === 'spends-money' && { sideEffects: tool.sideEffects }),
        ...(tool.inputExample === undefined ? {} : { inputExample: tool.inputExample }),
        ...gate,
        timeoutMs: 30000, maxOutputBytes: 65536, ...discoveryFields(tool, metadata),
      },
      policy: { authorize: async ctx => {
        if (!await active(ctx)) return 'deny';
        const auth = await required.resolveAuth({ pluginId: snapshot.pluginId, principalId: ctx.principal.id });
        return auth && await active(ctx) ? 'allow' : 'deny';
      } },
      handler: async ctx => {
        const auth = await required.resolveAuth({ pluginId: snapshot.pluginId, principalId: ctx.principal.id });
        if (!auth || !await active(ctx)) throw new ToolInputError({ message: 'Plugin tool is disabled or was reloaded.' });
        const input = requireInputRecord({ input: ctx.input });
        return tool.handler({ pluginId: snapshot.pluginId, sdk: snapshot.sdk, auth, input, signal: ctx.signal }, {});
      },
    } satisfies ToolRegistration;
    return withApproval({ registration, effect, applyApproval });
  }));
}
/** Host lifecycle attaches one revocable scope to its existing registry. Disposal removes only
 * this scope's tools and subscription. A failed replacement leaves the previous generation. */
export function attachPluginContributionTools(required: PluginToolContributionPorts & { registry: ToolRegistry }, optional: PluginToolContributionOptions = {}) {
  const scope = createToolRegistrationScope({ registry: required.registry });
  const refresh = () => scope.replace({ registrations: buildPluginContributionToolRegistrations(required, optional) });
  refresh();
  const unsubscribe = required.contributions.subscribe({ onChanged: refresh });
  return { dispose(_required: Record<string, never>, _optional: Record<string, never> = {}) { unsubscribe(); scope.replace({ registrations: [] }); } };
}
