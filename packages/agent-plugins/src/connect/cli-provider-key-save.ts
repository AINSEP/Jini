/**
 * @file The `cli-provider-key` credential: a person pastes a provider's API key into the secure card and
 * the host stores it for one CLI. The model names the CLI and the provider, never the key. The host's
 * saved-key source (`savedKeys` in `@jini-ai/agent-runtime/provider-env`) reads it back on every run.
 */
// A provider that needs more than one value gets one card field each; the model sees none of them.
import { readCardInput } from './card-input.js';
import { ToolInputError, type ToolExecutionContext, type ToolHandler } from '@jini-ai/core';
import type { RuntimeProviderKey, RuntimeProviderKeyField } from '@jini-ai/core/contracts/agents';
import type { SurfaceCardApp, SurfaceCardSecretDeps, SurfaceCardSecretForm, SurfaceCardSecretRun, SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import { isProviderKeySaved, providerKeyFields, searchProviderKeys } from '@jini-ai/core/provider-keys';

/** The parts of an agent definition this needs; the runtime's `AGENT_DEFS` satisfies it. */
export interface CliProviderKeyCli {
  readonly id: string;
  readonly name: string;
  readonly providerKeys?: readonly RuntimeProviderKey[] | undefined;
}

export interface CliProviderKeySaveDeps extends SurfaceCardSecretDeps {
  /** The credential save tool's public id, which the card answers. */
  readonly toolId: string;
  readonly app: SurfaceCardApp;
  readonly cards: Pick<SurfaceCardsPort, 'defineSecretCardTool'>;
  readonly clis: () => readonly CliProviderKeyCli[];
  /** The host's permission check; throws to refuse. */
  readonly authorize: (required: { ctx: ToolExecutionContext }) => Promise<void>;
  /** Remove the owner's saved fields together in the host credential store. */
  readonly removal?: {
    readonly ownerPrincipalId: string;
    remove(input: { agentId: string; providerId: string; envNames: readonly string[]; principalId: string }): Promise<void>;
  };
  /** Seal and store the key, replacing any saved one for this CLI and name. */
  // Called once per filled field, with that field's value.
  readonly save: (required: { agentId: string; providerId: string; envName: string; value: string; principalId: string }) => Promise<void>;
}

interface Target { readonly cli: CliProviderKeyCli; readonly provider: RuntimeProviderKey; readonly principalId: string }
type Result = { saved: true; agentId: string; providerId: string } | { saved: false; reason: string; message?: string };

// The longest key the runtime forwards to a CLI.
const MAX_KEY_LENGTH = 4096;
// How many targets one refusal names, so a CLI with hundreds of providers never returns them all.
const MAX_LISTED_TARGETS = 8;

/** Matching targets for a part of a provider's id or name, bounded. */
function suggestions({ target, clis }: { target: unknown; clis: readonly CliProviderKeyCli[] }): string {
  const text = typeof target === 'string' ? target.slice(0, 80) : '';
  const [first = '', ...rest] = text.split('/');
  const named = clis.filter(cli => cli.id === first);
  const query = named.length > 0 || rest.length > 0 ? rest.join('/') : first;
  const found = (named.length > 0 ? named : clis).flatMap(cli => {
    const { matches, total } = searchProviderKeys({ providers: cli.providerKeys ?? [], query }, { limit: MAX_LISTED_TARGETS });
    return total === 0 ? [] : [{ entries: matches.map(provider => `${cli.id}/${provider.providerId} (${provider.label})`), total }];
  });
  // CLIs that share a table would otherwise fill the list with one provider each.
  const best = found[0];
  if (!best) return `No provider matches. Pass part of a provider's name as target to search.`;
  const more = best.total - best.entries.length;
  const others = more > 0 ? ` and ${more} more; pass more of the name to narrow it` : '';
  return `Matching targets: ${best.entries.join(', ')}${others}.`;
}

function resolveTarget({ target, clis }: { target: unknown; clis: readonly CliProviderKeyCli[] }): Omit<Target, 'principalId'> {
  const valid = clis.flatMap(cli => (cli.providerKeys ?? []).map(provider => ({ id: `${cli.id}/${provider.providerId}`, cli, provider })));
  const found = valid.find(entry => entry.id === target);
  if (found) return { cli: found.cli, provider: found.provider };
  const list = valid.length <= MAX_LISTED_TARGETS
    ? `Valid targets: ${valid.map(entry => entry.id).join(', ') || 'none'}.`
    : suggestions({ target, clis });
  throw new ToolInputError({ dispatch: 'not-dispatched', message: `Unknown CLI or provider. Set target to "<cli id>/<provider id>". ${list}` });
}

class InvalidKeyError extends Error {}
class MissingValueError extends Error {}

/** A pasted value often carries a trailing newline or space, which is not part of it. */
export function pastedValue({ value }: { value: unknown }): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > MAX_KEY_LENGTH || /[\0\r\n]/.test(text)) throw new InvalidKeyError();
  return text;
}

/** A provider with one secret keeps the original form, whose single field is named `key`. */
function isSingleKey(provider: RuntimeProviderKey): boolean {
  return provider.fields === undefined;
}

function formFields(provider: RuntimeProviderKey): SurfaceCardSecretForm['fields'] {
  if (isSingleKey(provider)) return [{ kind: 'string', name: 'key', label: 'API key', required: true, secret: true }];
  return providerKeyFields({ provider }).map(({ envName, label, secret, required }) => ({
    kind: 'string' as const, name: envName, label: required ? label : `${label} (optional)`, required,
    ...(secret ? { secret: true as const } : {}),
  }));
}

function submittedValue(provider: RuntimeProviderKey, field: RuntimeProviderKeyField, values: Readonly<Record<string, unknown>>): string {
  const value = pastedValue({ value: values[isSingleKey(provider) ? 'key' : field.envName] });
  if (!value && field.required) throw new InvalidKeyError();
  return value;
}

/** Every filled value, checked before anything is stored so a refused card saves nothing. */
function filledValues({ provider, values }: { provider: RuntimeProviderKey; values: Readonly<Record<string, unknown>> }): [string, string][] {
  const filled = providerKeyFields({ provider })
    .map((field): [string, string] => [field.envName, submittedValue(provider, field, values)])
    .filter(([, value]) => value !== '');
  if (!isProviderKeySaved({ provider, savedNames: new Set(filled.map(([name]) => name)) })) throw new MissingValueError();
  return filled;
}

function missingMessage(provider: RuntimeProviderKey): string {
  const fields = providerKeyFields({ provider });
  const labels = (names: readonly string[]) => names.map(name => fields.find(field => field.envName === name)?.label ?? name).join(' and ');
  const groups = provider.requiredOneOf;
  return groups ? `Fill in ${groups.map(labels).join(', or ')}.` : 'Fill in at least one value.';
}

function result({ prep, run }: { prep: Target; run: SurfaceCardSecretRun<null> }): Result {
  if (run.status === 'saved') return { saved: true, agentId: prep.cli.id, providerId: prep.provider.providerId };
  if (run.status === 'failed') return { saved: false, reason: 'error', message: run.safeMessage };
  return { saved: false, reason: run.status };
}

function form({ prep: { cli, provider }, app }: { prep: Target; app: SurfaceCardApp }): SurfaceCardSecretForm {
  const single = isSingleKey(provider);
  return {
    title: `Save your ${provider.label} key for ${cli.name}`,
    description: `${cli.name} and the commands it runs can read ${single ? 'this key' : 'these values'}. `
      + `The assistant never sees ${single ? 'it' : 'them'}. Saving replaces ${single ? 'any key already saved' : 'what you fill in'}.`,
    // The title already names the CLI and the provider, so the only row is the link.
    details: provider.helpUrl
      ? [{ label: provider.helpKind === 'docs' ? 'Provider docs' : 'Get a key', value: provider.helpUrl, format: 'link' }]
      : [],
    submitLabel: 'Save key',
    fields: formFields(provider),
    app,
  };
}

function safeError(prep: Target | undefined) {
  return (error: unknown): string | undefined => {
    if (error instanceof InvalidKeyError) return 'That is not a usable key. Paste it on one line.';
    return error instanceof MissingValueError && prep ? missingMessage(prep.provider) : undefined;
  };
}

async function removeKey(deps: CliProviderKeySaveDeps, ctx: ToolExecutionContext, target: unknown) {
  const { removal } = deps;
  if (!removal) throw new ToolInputError({ message: 'CLI provider key deletion is unavailable.' });
  await deps.authorize({ ctx });
  const principalId = ctx.principal.id;
  if (principalId !== removal.ownerPrincipalId) throw new ToolInputError({ message: 'Only the owner can delete a saved CLI provider key.' });
  const { cli, provider } = resolveTarget({ target, clis: deps.clis() });
  const identity = { agentId: cli.id, providerId: provider.providerId };
  const envNames = providerKeyFields({ provider }).map(field => field.envName);
  ctx.signal.throwIfAborted();
  await removal.remove({ ...identity, principalId, envNames });
  return { deleted: true, ...identity };
}

/** The `cliProviderKey` adapter for `createCredentialSaveTools`. */
export function createCliProviderKeySaveAdapter(deps: CliProviderKeySaveDeps): ToolHandler {
  return async (ctx, optional = {}) => {
    const input = readCardInput(ctx.input, fields => fields);
    if (input.action === 'delete') return removeKey(deps, ctx, input.target);
    let prepared: Target | undefined;
    const card = deps.cards.defineSecretCardTool<Target, null, Result>({
      toolId: deps.toolId,
      prepare: async ({ ctx }) => {
        const target = resolveTarget({ target: input.target, clis: deps.clis() });
        await deps.authorize({ ctx });
        prepared = { ...target, principalId: ctx.principal.id };
        return prepared;
      },
      form: ({ prep }) => form({ prep, app: deps.app }),
      save: async ({ values, prep }) => {
        const { cli, provider, principalId } = prep;
        for (const [envName, value] of filledValues({ provider, values })) {
          await deps.save({ agentId: cli.id, providerId: provider.providerId, envName, value, principalId });
        }
        return null;
      },
      result,
      outcome: ({ prep, run }) => {
        if (run.status === 'saved') {
          return { state: 'success', title: 'Key saved', message: `${prep.cli.name} uses this key from its next run.` };
        }
        return run.status === 'failed' ? { state: 'failure', title: 'Key not saved', message: run.safeMessage } : undefined;
      },
    }, { safeError: error => safeError(prepared)(error) });
    return card.handler({ surfaceExchanges: deps.surfaceExchanges, askThenReport: deps.askThenReport })(ctx, optional);
  };
}
