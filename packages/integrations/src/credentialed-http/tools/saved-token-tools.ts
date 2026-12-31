import {
  adaptLegacyAuthorize, defineTool, createApprovalHandler, indexCatalogById, requireInputRecord,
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
  function tool(name: string, purpose: string, description: string, properties: Record<string, unknown>, required: string[], write = false): AgentToolDefinition {
    return defineTool({
      name, purpose, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
      authorization: { permission: write ? permissions.write : permissions.read },
      sideEffects: write ? 'mutates-durable-state' : 'none',
    });
  }
  return [
    tool(ids.list, 'List saved API tokens by label.', `List saved API tokens by label.
Use when: Find a label for a saved connection.
Don't use when: Use verify to check a specific label.
Arguments: No arguments are required.
Returns: Connection summaries without token values.
Side effects: Reads saved connections only.
Fails when: You lack read access or the store is unavailable.`, {}, []),
    tool(ids.verify, 'Verify a saved API token.', `Verify a saved API token.
Use when: Check a connection before making a request.
Don't use when: Use list to find a label or save to enter a new token.
Arguments: Supply the saved label.
Returns: The verification result for the connection.
Side effects: May contact the configured service without changing the saved token.
Fails when: The label is unknown, access is denied or verification fails.`, { label }, ['label']),
    tool(ids.makeRequest, 'Call a saved API using its token.', `Call a saved API using its token.
Use when: The user needs an API operation on a configured service.
Don't use when: Use verify for a connection check. Never include the token in the request arguments.
Arguments: Supply label, method and url. Add optional headers and body as needed.
Returns: The service response through the configured request adapter.
Side effects: Contacts the service and may change remote data. DELETE requires approval.
Fails when: The destination is outside the connection, access is denied or the service rejects the request.`, {
      label, method: { type: 'string' }, url: { type: 'string' }, headers: { type: 'object' }, body: {},
    }, ['label', 'method', 'url'], true),
    tool(ids.save, 'Ask the person to enter a token privately for this label.', `Ask the person to enter a token privately for this label.
Use when: The user wants to store or replace a token.
Don't use when: Use list to see existing labels. Never request the token in chat.
Arguments: Supply only the connection label.
Returns: Whether the token was saved.
Side effects: Opens a private entry form and writes the submitted token to the workspace store.
Fails when: Write access is denied, the form is cancelled or the store cannot save the token.`, { label }, ['label'], true),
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
