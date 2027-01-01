import type { ToolExecutionOptions } from "@jini-ai/core";
import { loadPluginCredentialCardsSafely } from "./plugin-credential-card.js";
import type { PluginCredentialCard } from '@jini-ai/core/contracts/credentials';
import type { ToolMetadataById } from '@jini-ai/core';
import { buildDomainRegistrations, indexCatalogById, requireInputRecord, requireString, ToolInputError, type AgentToolDefinition, type DerivedRiskByToolId, type ToolExecutionContext, type ToolHandler, type ToolRegistration } from '@jini-ai/core';


/** Host credential kinds delegate to the existing domain authorization and sealed-store owners.
 * Jini owns the secret-card lifecycle; this module only routes non-secret model metadata.
 */
export interface CredentialSaveAdapters {
  readonly apiCreate: ToolHandler;
  readonly apiRotate: ToolHandler;
  readonly mediaProvider: ToolHandler;
  readonly sourceControl: ToolHandler;
  readonly publishHost: ToolHandler;
  readonly agentPluginToken: ToolHandler;
  readonly pluginProvider: ToolHandler;
  /** A provider plugin's settings card (`saveKind: "provider-settings"`); absent where no settings store is wired. */
  readonly providerSettings?: ToolHandler;
  /** A provider API key for a chat CLI, target "<cli id>/<provider id>"; see `createCliProviderKeySaveAdapter`. */
  readonly cliProviderKey?: ToolHandler;
}

/** @agent-note The host supplies its exact product description, including examples and tool navigation. No default description is selected here.
 * The catalog only appends shared guidance on choosing the credential kind. */
export interface CredentialSaveMessages { readonly description: string; readonly oauthRefusal: string }

const KINDS = ['api', 'media-provider', 'source-control', 'publish-host', 'agent-plugin-token', 'plugin-provider', 'provider-settings', 'cli-provider-key'] as const;
type CredentialKind = typeof KINDS[number];

// A plugin card fixes its row on the server, so no label, base URL or category may ride along.
const SAVE_FIELDS = {
  api: ['label', 'baseUrl', 'category', 'worksFor'],
  'api rotation': ['target'],
  'media-provider': ['target', 'reason'],
  'source-control': ['target', 'label'],
  'publish-host': ['target', 'prefill'],
  'agent-plugin-token': ['target'],
  'plugin-provider': ['target'],
  'provider-settings': ['target'],
  'cli-provider-key': ['target', 'action'],
} as const satisfies Record<CredentialKind | 'api rotation', readonly string[]>;

const SAVE_FIELD_GUIDANCE = Object.entries(SAVE_FIELDS)
  .map(([kind, fields]) => `${kind}: ${fields.join(', ')}`).join('; ');

/** Model input carries non-secret metadata only. Schema additionalProperties is descriptive:
 * selectSave and each domain handler enforce the allowed keys independently, so no model-issued
 * argument can smuggle a token into the human-form path. Creation and rotation have distinct
 * contracts: optional creation hints make a new row; target addresses an existing credential.
 */

function buildCredentialSaveCatalog({ toolId, categories, description }: { toolId: string; categories: readonly string[]; description: string }): AgentToolDefinition[] {
  return [{
  name: toolId,
  purpose: 'Open a secure human form to save or rotate a workspace credential by domain kind.',
  description: `${description}
Use when: Saving a new credential, rotating an existing API credential, saving (or replacing) a provider API key for a chat CLI, or updating provider settings in the owning domain’s human form. The human enters any secrets directly in that form.
Don't use when: You need browser sign-in for an installed plugin (agent_plugin_connect), OAuth for an external MCP server (external_mcp_oauth_connect), or external MCP server configuration (external_mcp_save). To reuse an existing project key, use credential_copy_from_project if available.
Arguments: Choose kind first ('api' | 'media-provider' | 'source-control' | 'publish-host' | 'agent-plugin-token' | 'plugin-provider' | 'provider-settings' | 'cli-provider-key'). For 'cli-provider-key', the owner can pass action 'delete' to remove the saved key without a form. The target is "<cli id>/<provider id>", for example "opencode/google"; the CLI, and the commands it runs, can read the saved key. To look a provider up, pass part of its name as target; the refusal lists a few matching targets. Allowed non-secret metadata by kind (api with target rotates): ${SAVE_FIELD_GUIDANCE}. Omit target for kind 'api' creation; for 'publish-host', prefill must be a string-valued object without a target key.
Returns: The owning adapter’s result, with any transformation from the host’s savedResult hook. Fields depend on the selected kind and host.
Side effects: Deletion removes saved CLI provider fields directly. Saving delegates to the credential or settings owner, which runs its human form and handles any save or rotation.
Fails when: ToolInputError for malformed input, a missing or unknown kind, disallowed fields, publish-host prefill that is not an object or includes target, unavailable provider settings, CLI provider keys or card authorization, an unknown CLI or provider (the message lists matching targets), or a plugin card that requires OAuth. Domain adapter and host result-hook failures propagate.
Keywords: save key, replace token, provider setup
Example requests: "Save my API key for this provider.", "Replace the access token for my installed plugin."`,
  sideEffects: 'mutates-durable-state',
  authorization: { permission: 'resolved-per-kind' },
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['kind'],
    properties: {
      kind: { type: 'string', enum: [...KINDS], description: 'Credential domain. Determines the accepted fields and whether a target is needed.' },
      action: { type: 'string', enum: ['delete'], description: 'Only for cli-provider-key. Delete the saved fields for this target as the owner. Omit to save or replace.' },
      target: { type: 'string', minLength: 1, description: 'Existing API credential label to rotate, media/source-control/publish/plugin provider ID, or installed plugin ID, or "<cli id>/<provider id>" for a CLI provider key, according to kind. For kind api, omit target to create a credential.' },
      label: { type: 'string', description: 'Optional new API or source-control credential label; never a secret.' },
      baseUrl: { type: 'string', description: 'API creation only: non-secret base URL prefill.' },
      worksFor: { type: "array", items: { type: "string" }, description: "API creation only: explicit host or vendor IDs to preselect in the secure form." },
      category: { type: 'string', enum: [...categories], description: 'API creation only: category prefill.' },
      reason: { type: 'string', maxLength: 1000, description: 'Media only: non-secret reason shown on the form.' },
      prefill: { type: 'object', additionalProperties: { type: 'string' }, description: 'Publish only: provider-declared non-secret credential fields. Never tokens, keys or passwords.' },
    },
  },
}];
}

/** Select one domain owner without authorizing, opening a card, or inspecting secret fields.
 * @param required - Kind, non-secret metadata and injected domain handlers.
 * @returns The selected handler and its original input contract.
 * @throws ToolInputError for unknown kinds, cross-kind fields or malformed prefill.
 * @complexity Time/space O(k + f), input keys plus publish prefill fields.
 */
function selectSave({ input, adapters, toolId }: { input: Record<string, unknown>; adapters: CredentialSaveAdapters; toolId: string }, _optional = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  const kind = requireString({ input, key: 'kind' });
  if (!KINDS.includes(kind as CredentialKind)) throw new ToolInputError({ message: 'Unknown credential kind. Use api, media-provider, source-control, publish-host, agent-plugin-token, plugin-provider, provider-settings or cli-provider-key.' });
  const selectedKind = kind as CredentialKind;
  const { kind: _kind, ...metadata } = input;
  validateSaveFields({ selectedKind, metadata, toolId });
  return routeSave({ selectedKind, metadata, adapters });
}

function validateSaveFields({ selectedKind, metadata, toolId }: {
  selectedKind: CredentialKind; metadata: Record<string, unknown>; toolId: string;
}): void {
  // Presence of target selects rotation even when the owner will reject its value.
  const contract = selectedKind === 'api' && 'target' in metadata ? 'api rotation' : selectedKind;
  const fields: readonly string[] = SAVE_FIELDS[contract];
  const rejected = Object.keys(metadata).find(key => !fields.includes(key));
  // Quote only the bounded field name so callers can correct the input without echoing its value.
  if (rejected !== undefined) {
    throw new ToolInputError({ message: `${toolId} rejects field ${JSON.stringify(rejected.slice(0, 80))} for ${contract}. Allowed fields: ${fields.join(', ')}. Enter secrets in the human form.` });
  }
}

function routeSave({ selectedKind, metadata, adapters }: {
  selectedKind: CredentialKind; metadata: Record<string, unknown>; adapters: CredentialSaveAdapters;
}, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  const { target: _target, ...hints } = metadata;
  // Forward the raw target under the owner's field name. Its validation retains the exact
  // per-kind error and ordering; a generic target validator would change both.
  switch (selectedKind) {
    case 'api': return selectApiSave({ metadata, hints, adapters });
    case 'media-provider':
    case 'source-control': return selectProviderSave({ selectedKind, metadata, hints, adapters });
    case 'agent-plugin-token': {
      return { handler: adapters.agentPluginToken, input: { ...hints, pluginId: metadata.target } };
    }
    case 'publish-host': return selectPublishSave({ metadata, adapters });
    case 'provider-settings': return selectProviderSettingsSave({ adapters, target: metadata.target });
    case 'plugin-provider': return { handler: adapters.pluginProvider, input: { provider: metadata.target } };
    case 'cli-provider-key': return selectCliProviderKeySave({ adapters, target: metadata.target, action: metadata.action });
    // selectSave validates KINDS; adding a kind must also add its route here.
    default: return selectedKind satisfies never;
  }
}

function selectProviderSettingsSave({ adapters, target }: { adapters: CredentialSaveAdapters; target: unknown }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  if (!adapters.providerSettings) throw new ToolInputError({ message: 'Provider settings are not available here.' });
  return { handler: adapters.providerSettings, input: { pluginId: target } };
}

function selectCliProviderKeySave({ adapters, target, action }: { adapters: CredentialSaveAdapters; target: unknown; action: unknown }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  if (!adapters.cliProviderKey) throw new ToolInputError({ message: 'CLI provider keys are not available here.' });
  if (action !== undefined && action !== 'delete') throw new ToolInputError({ message: 'Unknown CLI provider key action.' });
  return { handler: adapters.cliProviderKey, input: { target, ...(action && { action }) } };
}

/** Forward a provider target to its existing domain, retaining that domain's validation. */
function selectProviderSave({ selectedKind, metadata, hints, adapters }: { selectedKind: 'media-provider' | 'source-control'; metadata: Record<string, unknown>; hints: Record<string, unknown>; adapters: CredentialSaveAdapters }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  return { handler: selectedKind === 'media-provider' ? adapters.mediaProvider : adapters.sourceControl, input: { ...hints, provider: metadata.target } };
}

function selectApiSave({ metadata, hints, adapters }: { metadata: Record<string, unknown>; hints: Record<string, unknown>; adapters: CredentialSaveAdapters; }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  if (!('target' in metadata)) return { handler: adapters.apiCreate, input: metadata };
  return { handler: adapters.apiRotate, input: { ...hints, label: metadata.target } };
}

function selectPublishSave({ metadata, adapters }: { metadata: Record<string, unknown>; adapters: CredentialSaveAdapters; }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  // requireInputRecord intentionally accepts arrays; publish prefill requires named fields.
  if (Array.isArray(metadata.prefill)) throw new ToolInputError({ message: 'Credential prefill must be an object.' });
  const prefill = metadata.prefill === undefined ? {} : requireInputRecord({ input: metadata.prefill });
  // Keep the resolved target binding authoritative; provider validation owns all other field names.
  if ('target' in prefill) throw new ToolInputError({ message: 'Credential prefill cannot replace target.' });
  return { handler: adapters.publishHost, input: { ...prefill, target: metadata.target } };
}

/** A declared destination reuses the existing permission, validation, probe and sealed-store owner. */
function routePluginCard({ card, selected, adapters, oauthRefusal }: { oauthRefusal: string; card?: PluginCredentialCard | undefined; selected: { handler: ToolHandler; input: Record<string, unknown> }; adapters: CredentialSaveAdapters }, _options = {}): { handler: ToolHandler; input: Record<string, unknown> } {
  if (!card) return selected;
  const target = card.saveTarget ?? card.providerId;
  switch (card.saveKind) {
    case 'publish-host': return { handler: adapters.publishHost, input: { target } };
    case 'source-control': return { handler: adapters.sourceControl, input: { provider: target } };
    case 'agent-plugin-token': return { handler: adapters.agentPluginToken, input: { pluginId: target } };
    case 'provider-settings': return selectProviderSettingsSave({ adapters, target });
    case 'oauth': throw new ToolInputError({ dispatch: 'not-dispatched', message: oauthRefusal });
    default: return selected;
  }
}


/** Domain saves own the human exchange; one shared result hook attaches successful project saves. */
async function invokeSaveAdapter({ selected, ctx, options, savedResult }: {
  selected: { handler: ToolHandler; input: Record<string, unknown> }; ctx: ToolExecutionContext; options: ToolExecutionOptions;
  savedResult?: ((input: { result: unknown }) => Promise<unknown>) | undefined;
}, _optional = {}): Promise<unknown> {
  const result = await selected.handler({ ...ctx, input: selected.input }, options);
  return savedResult ? savedResult({ result }) : result;
}

/** What `buildCredentialSaveRegistrations` receives per host: the optional plugin-card hooks and result hook. */
interface CredentialSaveRegistrationInput {
  readonly adapters: CredentialSaveAdapters;
  readonly loadPluginCredentialCards?: () => Promise<readonly PluginCredentialCard[]>;
  readonly authorizePluginProvider?: (ctx: ToolExecutionContext) => Promise<void>;
  readonly adaptersForCards?: (required: { cards: readonly PluginCredentialCard[] }) => CredentialSaveAdapters;
  readonly savedResult?: (input: { result: unknown }) => Promise<unknown>;
}

function prepareSave(input: unknown, adapters: CredentialSaveAdapters, toolId: string) {
  try {
    return selectSave({ input: requireInputRecord({ input }), adapters, toolId });
  } catch (error) {
    if (!(error instanceof ToolInputError)) throw error;
    throw new ToolInputError({ message: error.message, dispatch: 'not-dispatched' }, { cause: error });
  }
}

/** Route one save call to its domain owner; a plugin-provider save first resolves the plugin's declared card. */
async function runCredentialSave({ ctx, options, toolId, oauthRefusal, hooks }: {
  ctx: ToolExecutionContext; options: ToolExecutionOptions; toolId: string; oauthRefusal: string; hooks: CredentialSaveRegistrationInput;
}): Promise<unknown> {
  const { adapters, loadPluginCredentialCards, authorizePluginProvider, adaptersForCards, savedResult } = hooks;
  const selected = prepareSave(ctx.input, adapters, toolId);
  if (selected.handler !== adapters.pluginProvider || !loadPluginCredentialCards) {
    return invokeSaveAdapter({ selected, ctx, options, savedResult });
  }
  // A card can choose a domain, so require the entry permission before reading plugin data.
  if (!authorizePluginProvider) throw new ToolInputError({ dispatch: 'not-dispatched', message: 'Plugin credential card authorization is unavailable. Use the credential kind directly.' });
  await authorizePluginProvider(ctx);
  const cards = await loadPluginCredentialCardsSafely({ loadCards: loadPluginCredentialCards, workspaceId: '' });
  const resolvedAdapters = adaptersForCards?.({ cards }) ?? adapters;
  const card = cards.find(entry => entry.providerId === selected.input.provider);
  const resolved = { ...selected, handler: resolvedAdapters.pluginProvider };
  const routed = routePluginCard({ card, selected: resolved, adapters: resolvedAdapters, oauthRefusal });
  const result = await routed.handler({ ...ctx, input: routed.input }, options);
  return savedResult ? savedResult({ result }) : result;
}

/** @agent-note The host supplies its reviewed metadata, public tool id and credential categories. Save adapters keep authorization and persistence in that host. */
export function createCredentialSaveTools({ metadata: toolMetadata, toolId: CREDENTIAL_SAVE_TOOL_ID, categories: CUSTOM_CREDENTIAL_CATEGORIES, messages, catalogModule }: {
  metadata: ToolMetadataById; toolId: string; categories: readonly string[]; messages: CredentialSaveMessages; catalogModule: string;
}, _optional: Record<string, never> = {}) {
  const credentialSaveCatalog = buildCredentialSaveCatalog({ toolId: CREDENTIAL_SAVE_TOOL_ID, categories: CUSTOM_CREDENTIAL_CATEGORIES, description: messages.description });
  const credentialSaveDerivedRisk: DerivedRiskByToolId = new Map([[CREDENTIAL_SAVE_TOOL_ID, 'mutates-durable-state']]);

  /**
   * Register the sole credential save tool through the existing registry, forwarding options intact.
   * @param required - Domain adapters, each retaining its own authorization, validation and save port.
   * @returns One registration; no executable aliases for the retired tools.
   * @example buildCredentialSaveRegistrations({ adapters });
   * @complexity Registration O(1); each invocation performs O(k + f) routing before one domain save.
   */
  function buildCredentialSaveRegistrations(hooks: CredentialSaveRegistrationInput, _optional = {}): ToolRegistration[] {
    return buildDomainRegistrations({ metadata: toolMetadata,
      domain: 'credential-save', catalogModule,
      catalog: indexCatalogById({ catalog: credentialSaveCatalog }), derivedRisk: credentialSaveDerivedRisk,
      handlers: { [CREDENTIAL_SAVE_TOOL_ID]: (ctx, optional = {}) => runCredentialSave({ ctx, options: optional, toolId: CREDENTIAL_SAVE_TOOL_ID, oauthRefusal: messages.oauthRefusal, hooks }) },
    });
  }

  return { credentialSaveCatalog, credentialSaveDerivedRisk, buildCredentialSaveRegistrations };
}
