import {
  buildDomainRegistrations, indexCatalogById, requireInputRecord, ToolInputError,
  type AgentToolDefinition, type ToolExecutionContext, type ToolHandler, type ToolMetadataById,
} from '@jini-ai/core';
import type { SurfaceCardSecretForm, SurfaceCardsPort, SurfaceCardSecretDeps } from '@jini-ai/core/contracts/cards';
import { ProviderKeyError, providerKeyResult } from '@jini-ai/core/errors/catalog';
import { apiKeyMetadata, type ApiKeysPort } from '@jini-ai/core/provider-keys';
import { pastedValue } from './cli-provider-key-save.js';

type Target = { action: 'add'; providerId: string } | { action: 'replace'; id: string };
export interface ApiKeyToolDeps extends SurfaceCardSecretDeps {
  toolId: string;
  metadata: ToolMetadataById;
  catalogModule: string;
  cards: Pick<SurfaceCardsPort, 'defineSecretCardTool'>;
  authorize(ctx: ToolExecutionContext): Promise<ApiKeysPort>;
  form(target: Target): Omit<SurfaceCardSecretForm, 'fields'>;
}

function invalid(): never {
  throw new ToolInputError({ message: new ProviderKeyError().message });
}

function text(value: unknown) {
  return typeof value === 'string' && value ? value : invalid();
}

function openForm(deps: ApiKeyToolDeps, target: Target): ToolHandler {
  const card = deps.cards.defineSecretCardTool<ApiKeysPort, null, { saved: boolean }>({
    toolId: deps.toolId,
    prepare: ({ ctx }) => deps.authorize(ctx),
    form: () => ({ ...deps.form(target), fields: [
      { kind: 'string', name: 'key', label: 'API key', required: true, secret: true },
    ] }),
    async save({ values, prep, signal }) {
      signal.throwIfAborted();
      const value = pastedValue({ value: values.key });
      if (!value) return invalid();
      if (target.action === 'add') await prep.add({ providerId: target.providerId, value });
      else await prep.replace({ id: target.id, value });
      return null;
    },
    outcome: () => undefined,
    result: ({ run }) => ({ saved: run.status === 'saved' }),
  }, { safeError: () => undefined });
  return card.handler({ surfaceExchanges: deps.surfaceExchanges, askThenReport: deps.askThenReport });
}

async function manage(port: ApiKeysPort, input: Record<string, unknown>) {
  if (input.action === 'list') return { keys: (await port.list()).map(apiKeyMetadata) };
  const id = text(input.id);
  if (input.action === 'share') {
    if (!port.share) return invalid();
    await port.share({ id });
    return { saved: true };
  }
  if (input.action === 'check') return { valid: await port.check({ id }) === true };
  if (input.action === 'remove') return { removed: await port.remove({ id }) === true };
  if (input.action !== 'switchUse' || typeof input.enabled !== 'boolean') return invalid();
  await port.switchUse({ id, use: text(input.use), enabled: input.enabled });
  return { saved: true };
}

function handler(deps: ApiKeyToolDeps): ToolHandler {
  return async (ctx, options = {}) => {
    const result = await providerKeyResult(async () => {
      const input = requireInputRecord({ input: ctx.input });
      if (Object.keys(input).some(key => !['action','providerId','id','use','enabled'].includes(key))) return invalid();
      const { action } = input;
      if (action === 'add') return await openForm(deps, { action, providerId: text(input.providerId) })(ctx, options);
      if (action === 'replace') return await openForm(deps, { action, id: text(input.id) })(ctx, options);
      return await manage(await deps.authorize(ctx), input);
    });
    return result.ok ? result.value : invalid();
  };
}

export function createApiKeyTools(deps: ApiKeyToolDeps) {
  const { toolId, metadata, catalogModule } = deps;
  const catalog: AgentToolDefinition[] = [{
    name: toolId, purpose: 'Manage saved provider keys.',
    description: "Manage saved provider keys without exposing their values.\nUse when: List or manage saved provider keys. Share a local record only on explicit request when shared is false.\nDon't use when: Sending a prompt or collecting key text. Never ask for key text.\nArguments: action and providerId for add, id for other changes, plus use and enabled for switchUse.\nReturns: Metadata, a secure human form for add or replace, or the check or change result.\nSide effects: May save, replace, share or remove a key or change its enabled uses.\nFails when: The request is unauthorized, a field is invalid or the store is unavailable.",
    authorization: { permission: 'resolved-per-kind' }, sideEffects: 'mutates-durable-state',
    inputSchema: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: ['list','add','replace','switchUse','check','remove','share'] },
      providerId: { type: 'string' }, id: { type: 'string' }, use: { type: 'string' }, enabled: { type: 'boolean' },
    } },
  }];
  const registrations = buildDomainRegistrations({ metadata, catalogModule, domain: 'api-keys',
    catalog: indexCatalogById({ catalog }), derivedRisk: new Map([[toolId, 'mutates-durable-state']]),
    handlers: { [toolId]: handler(deps) } });
  return { catalog, registrations };
}
