import {
  adaptLegacyAuthorize, createApprovalHandler, indexCatalogById, requireInputRecord,
  requireString, requireToolPermission, ToolInputError, type AgentToolDefinition, type ToolHandler,
} from '@jini-ai/core';
import type { SurfaceCardSecretDeps, SurfaceCardsPort } from '@jini-ai/core/contracts/cards';
import type { CredentialedRequestPort } from '@jini-ai/core/contracts/credentials';
import type { CredentialApprovalPort, CredentialToolActorDeps, CredentialToolSetsPort } from './credential-tool-operations.js';
import { createCredentialToolRegistrations } from './tool-registrations.js';

export interface SavedTokenHost extends Pick<CredentialToolActorDeps, 'authorize' | 'workspaceId'> {
  /** Workspace-bound summaries and a vault write. Resolve the label in this workspace at save time. */
  store: Pick<CredentialToolSetsPort, 'list'> & {
    save(input: { label: string; token: string; principalId: string; signal: AbortSignal }): Promise<void>;
  };
  /** Use the credential owner's guarded, response-redacting request adapter. */
  credentialedRequest: CredentialedRequestPort;
  cards: SurfaceCardSecretDeps & Pick<SurfaceCardsPort, 'defineSecretCardTool'> & Pick<CredentialApprovalPort, 'askHuman'>;
  permissions?: { read: string; write: string };
}

const ids = { list: 'token_list', verify: 'token_verify', makeRequest: 'token_request', save: 'token_save' };
const domain = 'saved_tokens';
const defaults = { read: 'credentials.read', write: 'credentials.write' };
const failure = 'The API token could not be saved.';

function definitions(permissions: typeof defaults): AgentToolDefinition[] {
  const label = { type: 'string', minLength: 1 };
  function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], write = false): AgentToolDefinition {
    return {
      name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
      authorization: { permission: write ? permissions.write : permissions.read },
      sideEffects: write ? 'mutates-durable-state' : 'none',
    };
  }
  return [
    tool(ids.list, 'List saved API tokens by label.', {}, []),
    tool(ids.verify, 'Verify a saved API token.', { label }, ['label']),
    tool(ids.makeRequest, 'Call a saved API using its token.', {
      label, method: { type: 'string' }, url: { type: 'string' }, headers: { type: 'object' }, body: {},
    }, ['label', 'method', 'url'], true),
    tool(ids.save, 'Ask the person to enter a token privately for this label.', { label }, ['label'], true),
  ];
}

function secretEntry(host: SavedTokenHost, permission: string): ToolHandler {
  const authorize = adaptLegacyAuthorize({ authorize: host.authorize });
  const check = (principalId: string) => requireToolPermission({
    authorize, workspaceId: host.workspaceId, principalId, permission,
  }, { entityType: domain });
  return host.cards.defineSecretCardTool<{ label: string; principalId: string }, void, { saved: boolean }>({
    toolId: ids.save,
    async prepare({ ctx }) {
      const input = requireInputRecord({ input: ctx.input });
      if (Object.keys(input).some(key => key !== 'label')) throw new ToolInputError({ message: 'Pass only the label.' });
      await check(ctx.principal.id);
      return { label: requireString({ input, key: 'label' }), principalId: ctx.principal.id };
    },
    form: ({ prep }) => ({
      title: 'Save API token', description: prep.label, submitLabel: 'Save',
      fields: [{ name: 'token', label: 'API token', kind: 'string', required: true, secret: true }],
    }),
    async save({ prep, values, signal }) {
      const token = values.token;
      if (typeof token !== 'string' || !token.trim()) throw new Error(failure);
      await check(prep.principalId);
      signal.throwIfAborted();
      await host.store.save({ ...prep, token, signal });
    },
    result: ({ run }) => ({ saved: run.status === 'saved' }),
    outcome: ({ run }) => run.status === 'saved'
      ? { state: 'success', title: 'API token', message: 'Saved.' }
      : { state: 'failure', title: 'API token', message: 'No token was saved.' },
  }, { safeError: () => failure, text: { saveFailure: failure } }).handler(host.cards);
}

/** Four registrations sharing the host's existing permission, exchange and DELETE approval paths. */
export function createSavedTokenTools(host: SavedTokenHost) {
  const permissions = host.permissions ?? defaults;
  const catalog = definitions(permissions);
  return createCredentialToolRegistrations({
    routeDeps: host, ports: host, saveToken: secretEntry(host, permissions.write),
    host: { vocabulary: {
      domain, entityType: domain, permissions, catalogModule: domain, metadata: {}, catalog: indexCatalogById({ catalog }),
    } },
    operations: {
      ids, sets: {
        list: async () => (await host.store.list({})).map(({ id, label, category, baseUrl, additionalHosts, worksFor, createdAt, updatedAt }) => ({
          credentialType: 'custom', configured: true, id, label, category, baseUrl, additionalHosts, worksFor, createdAt, updatedAt,
        })),
      }, pluginCards: { load: async () => [] },
      derivedRisk: new Map([
        [ids.list, 'none'], [ids.verify, 'none'], [ids.makeRequest, 'mutates-durable-state'], [ids.save, 'mutates-durable-state'],
      ]),
      modelFacingErrors: [], messages: { noDeleteChannel: 'DELETE requires a chat approval channel.' },
      recovery: { withSetup: ({ invoke }) => invoke() },
      approval: {
        handler: steps => createApprovalHandler(steps),
        askHuman: (input, options) => host.cards.askHuman(input, options),
        describeDelete: ({ label, host: origin, path }) => ({
          toolId: ids.makeRequest, errorCode: 'DELETE', title: 'Approve DELETE', confirmLabel: 'Delete',
          description: label + ' — ' + origin + path, details: [], danger: true,
        }),
      },
    },
  });
}
