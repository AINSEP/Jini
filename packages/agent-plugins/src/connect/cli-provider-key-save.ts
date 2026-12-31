/**
 * @file The `cli-provider-key` credential: a person pastes a provider's API key into the secure card and
 * the host stores it for one CLI. The model names the CLI and the provider, never the key. The host's
 * saved-key source (`savedKeys` in `@jini-ai/agent-runtime/provider-env`) reads it back on every run.
 */
import { requireInputRecord, ToolInputError, type ToolExecutionContext, type ToolHandler } from '@jini-ai/core';
import type { RuntimeProviderKey } from '@jini-ai/core/contracts/agents';
import type { SurfaceCardApp, SurfaceCardSecretDeps, SurfaceCardSecretRun, SurfaceCardsPort } from '@jini-ai/core/contracts/cards';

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
  /** Seal and store the key, replacing any saved one for this CLI and name. */
  readonly save: (required: { agentId: string; providerId: string; envName: string; value: string; principalId: string }) => Promise<void>;
}

interface Target { readonly cli: CliProviderKeyCli; readonly provider: RuntimeProviderKey; readonly principalId: string }
type Result = { saved: true; agentId: string; providerId: string } | { saved: false; reason: string; message?: string };

// The longest key the runtime forwards to a CLI.
const MAX_KEY_LENGTH = 4096;

function resolveTarget({ target, clis }: { target: unknown; clis: readonly CliProviderKeyCli[] }): Omit<Target, 'principalId'> {
  const valid = clis.flatMap(cli => (cli.providerKeys ?? []).map(provider => ({ id: `${cli.id}/${provider.providerId}`, cli, provider })));
  const found = valid.find(entry => entry.id === target);
  if (found) return { cli: found.cli, provider: found.provider };
  const list = valid.map(entry => entry.id).join(', ') || 'none';
  throw new ToolInputError({ message: `Unknown CLI or provider. Set target to "<cli id>/<provider id>". Valid targets: ${list}.` });
}

/** A pasted key often carries a trailing newline or space, which is not part of it. */
function pastedKey({ value }: { value: unknown }): string {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!key || key.length > MAX_KEY_LENGTH || /[\0\r\n]/.test(key)) throw new InvalidKeyError();
  return key;
}

class InvalidKeyError extends Error {}

function result({ prep, run }: { prep: Target; run: SurfaceCardSecretRun<null> }): Result {
  if (run.status === 'saved') return { saved: true, agentId: prep.cli.id, providerId: prep.provider.providerId };
  if (run.status === 'failed') return { saved: false, reason: 'error', message: run.safeMessage };
  return { saved: false, reason: run.status };
}

function form({ prep: { cli, provider }, app }: { prep: Target; app: SurfaceCardApp }) {
  return {
    title: `Save a ${provider.label} key for ${cli.name}`,
    description: `${cli.name}, and the commands it runs, can read this key. It is sealed on the server when you submit; `
      + 'the assistant never sees it. Saving again replaces the saved key.',
    details: [{ label: 'CLI', value: cli.name }, { label: 'Provider', value: provider.label }, { label: 'Get a key', value: provider.helpUrl }],
    submitLabel: 'Save key',
    fields: [{ kind: 'string' as const, name: 'key', label: 'API key', required: true, secret: true as const }],
    app,
  };
}

/** The `cliProviderKey` adapter for `createCredentialSaveTools`. */
export function createCliProviderKeySaveAdapter(deps: CliProviderKeySaveDeps): ToolHandler {
  return async (ctx, optional = {}) => {
    const input = requireInputRecord({ input: ctx.input });
    const card = deps.cards.defineSecretCardTool<Target, null, Result>({
      toolId: deps.toolId,
      prepare: async ({ ctx }) => {
        const target = resolveTarget({ target: input.target, clis: deps.clis() });
        await deps.authorize({ ctx });
        return { ...target, principalId: ctx.principal.id };
      },
      form: ({ prep }) => form({ prep, app: deps.app }),
      save: async ({ values, prep }) => {
        const { cli, provider, principalId } = prep;
        await deps.save({ agentId: cli.id, providerId: provider.providerId, envName: provider.envName, value: pastedKey({ value: values.key }), principalId });
        return null;
      },
      result,
      outcome: ({ prep, run }) => {
        if (run.status === 'saved') {
          return { state: 'success', title: 'Key saved', message: `${prep.cli.name} uses this key from its next run.` };
        }
        return run.status === 'failed' ? { state: 'failure', title: 'Key not saved', message: run.safeMessage } : undefined;
      },
    }, { safeError: error => error instanceof InvalidKeyError ? 'That is not a usable key. Paste it on one line.' : undefined });
    return card.handler({ surfaceExchanges: deps.surfaceExchanges, askThenReport: deps.askThenReport })(ctx, optional);
  };
}
