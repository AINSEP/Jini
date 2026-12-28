/** Moved classes in a neutral host: access tokens, the API-connection host and executable plugin
 *  tools, over the shipped google-workspace plugin. See `neutral-host.test.ts`. */
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asApiConnectionHooksModule, checkApiConnectionClientNamespace, createApiConnectionHost, parseApiConnectionDescriptor, parseApiConnectionsFile,
  startApiConnectionSignIn, type ApiConnectionDeclaration, type ApiConnectionHooksModule, type ApiConnectionOAuthCapabilities, type DeclaredApiConnection,
} from '@jini-ai/integrations/api-connections';
import { createApiConnectionVaultRecordStore, createApiConnectionVaultTokenStore, type ApiConnectionVaultPolicy } from '@jini-ai/integrations/api-connections/vault-stores';
import { createFrozenConnectionAccounts, registerAgentPluginExecutableTools } from '@jini-ai/agent-plugins/connect/executable';
import { createIssuedTokenMemories, defineAgentPluginToolContribution, type AgentPluginStateValue } from '@jini-ai/agent-plugins/lifecycle/tools';
import { createPluginContributionLoader, defineExecutablePluginContribution, type TrustedPluginPackage } from '@jini-ai/agent-plugins/lifecycle';
import { createAdminSurfaceCallbackInbox } from '@jini-ai/agent-plugins/admin-surfaces';
import { buildPluginContributionToolRegistrations, createPluginContributionRegistry, pluginToolIdFor } from '@jini-ai/plugins/host';
import { createMemoryCounterStore, createRateLimiter } from '@jini-ai/http-kit/rate-limit';
import {
  createOAuthUrlGuard, createPendingAuthorizationStore, generateOAuthState, invalidPendingAuthorizationState, isCallbackFieldName, isOAuthError,
  MAX_AUTHORIZATION_STATE_LENGTH, MAX_CALLBACK_FIELD_LENGTH, MAX_CALLBACK_FIELDS, oauthFlowOperations, PENDING_AUTHORIZATION_STATE_BYTES,
  secureEqualsForOwnerBinding, startLoopbackAuthorizationReceiver,
} from '@jini-ai/oauth';
import type { OAuthFetch } from '@jini-ai/core/contracts/oauth';
import type { SurfaceCardDetail } from '@jini-ai/core/contracts/cards';
import { removeDirectoryTree } from '@jini-ai/platform/fs';
import { createNeutralHost, createStudioVault, type NeutralHost } from './support/index.ts';

let root: string;
let host: NeutralHost;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'neutral-host-'));
  host = createNeutralHost({ root });
});
afterEach(() => removeDirectoryTree({ root }));

const PLUGIN_ID = 'google-workspace';
const SITE = 'https://studio.example.test';
const ADMIN = 'neutral-host-operator';
const CLIENT_SECRET = 'fake-client-secret-000000000000';
const SHEET_ID = 'studio-sheet-000000000000';
const SHEET = { spreadsheetId: SHEET_ID, properties: { title: 'Studio ledger' } };

/** Google's consent, token endpoint and the few API routes these calls reach. */
function fakeGoogle() {
  const state = { issued: [] as string[], api: [] as { method: string; path: string }[] };
  const challenges = new Map<string, string | null>();
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const consent = (authorizationUrl: string) => {
    const url = new URL(authorizationUrl);
    const code = `fake-code-${challenges.size + 1}`;
    challenges.set(code, url.searchParams.get('code_challenge'));
    return { code, state: url.searchParams.get('state') ?? '' };
  };
  const oauthFetch: OAuthFetch = async (_target, init) => {
    const form = new URLSearchParams(String(init?.body ?? ''));
    const challenge = challenges.get(form.get('code') ?? '');
    const verified = challenge === null || challenge === createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (challenge === undefined || !verified) return json(400, { error: 'invalid_grant' });
    const accessToken = `fake-access-${state.issued.length + 1}-${'c'.repeat(24)}`;
    state.issued.push(accessToken);
    return json(200, { access_token: accessToken, refresh_token: `fake-refresh-${'d'.repeat(24)}`, token_type: 'Bearer', expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/drive.file openid email' });
  };
  const api = (method: string, href: string, headers: Readonly<Record<string, string>>) => {
    const url = new URL(href);
    state.api.push({ method, path: url.pathname });
    const authorization = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1];
    if (!state.issued.some(token => authorization === `Bearer ${token}`)) return { status: 401, body: {} };
    if (url.pathname === '/drive/v3/about') return { status: 200, body: { user: { emailAddress: 'reader@example.test', permissionId: 'account-1' } } };
    if (url.pathname === '/v4/spreadsheets' && method === 'POST') return { status: 200, body: { spreadsheetId: 'new-sheet', spreadsheetUrl: `${SITE}/new`, sheets: [] } };
    if (url.pathname === `/v4/spreadsheets/${SHEET_ID}`) return { status: 200, body: SHEET };
    if (method === 'POST' && url.pathname.endsWith(':clear')) return { status: 200, body: { spreadsheetId: SHEET_ID, clearedRange: 'Sheet1!A1:B2' } };
    return { status: 404, body: {} };
  };
  return {
    state, consent, oauthFetch,
    pluginHttp: { async fetch({ url }: { url: string }, options: { method?: string; headers?: Record<string, string> } = {}) { const answer = api(options.method ?? 'GET', url, options.headers ?? {}); return json(answer.status, answer.body); } },
    httpClient: { async send({ request }: { request: { method: string; url: string; headers: Readonly<Record<string, string>> } }) {
      const answer = api(request.method, request.url, request.headers);
      return { status: answer.status, headers: { 'content-type': 'application/json' }, bodyText: JSON.stringify(answer.body), bodyTruncated: false };
    } },
  };
}

const oauth: ApiConnectionOAuthCapabilities = {
  flow: oauthFlowOperations, generateState: generateOAuthState, pendingStateBytes: PENDING_AUTHORIZATION_STATE_BYTES,
  invalidPendingState: invalidPendingAuthorizationState, secureEquals: secureEqualsForOwnerBinding, isOAuthError,
  maxAuthorizationStateLength: MAX_AUTHORIZATION_STATE_LENGTH,
  callbackFieldRules: { maxFields: MAX_CALLBACK_FIELDS, maxLength: MAX_CALLBACK_FIELD_LENGTH, acceptsName: name => isCallbackFieldName({ name }) },
  createPendingAuthorizationStore,
};

const packageRoot = path.dirname(createRequire(import.meta.url).resolve(`@jini-ai/agent-plugins/${PLUGIN_ID}`));
const shipped: TrustedPluginPackage = { pluginId: PLUGIN_ID, packageRoot };
const loader = createPluginContributionLoader({
  findPackages: async () => [{ trusted: shipped }],
  readFile: ({ plugin, filename }) => readFile(path.join(plugin.packageRoot, filename), 'utf8'),
  importModule: async ({ plugin, modulePath }) => ({ exported: ((await import(pathToFileURL(path.join(plugin.packageRoot, modulePath)).href)) as { default?: unknown }).default }),
});
const shippedFile = async (suffix: string) => (await readdir(packageRoot)).find(name => name.endsWith(suffix))!;

/** The shipped connection declaration, loaded with this host's reading of its client settings. */
async function declaredConnections(): Promise<{ connections: readonly DeclaredApiConnection[]; refusals: readonly string[] }> {
  const filename = await shippedFile('-connections.json');
  const segment = `${PLUGIN_ID.toUpperCase().replaceAll('-', '_')}_OAUTH_`;
  const clientNamespace = new RegExp(`"clientIdEnv"\\s*:\\s*"([A-Z0-9_]*?_)${segment}`).exec(await readFile(path.join(packageRoot, filename), 'utf8'))![1]!;
  const loaded = await loader.loadPluginContributionsFromSource({ plugin: shipped, definition: defineExecutablePluginContribution<ApiConnectionDeclaration, ApiConnectionHooksModule>({
    filename, contribution: 'API connections', parse: ({ raw }) => parseApiConnectionsFile({ raw, clientNamespace }), modulePath: ({ descriptor }) => descriptor.module,
    validate: ({ exported }) => asApiConnectionHooksModule({ exported }), refusal: ({ reason }) => reason }) });
  return { refusals: loaded.refusals, connections: loaded.items.map((item): DeclaredApiConnection => {
    checkApiConnectionClientNamespace({ pluginId: item.pluginId, clients: item.descriptor.clients, clientNamespace });
    const descriptor = parseApiConnectionDescriptor({ callbackFieldRules: oauth.callbackFieldRules, value: { ...item.descriptor.descriptor, pluginId: item.pluginId, connectionId: item.descriptor.id } });
    const { clients, budgets, scopeSets, apiOrigins, byoClient } = item.descriptor;
    return { pluginId: item.pluginId, descriptor, clients, budgets, scopeSets, apiOrigins, byoClient, module: item.module };
  }) };
}


/** This host's API connections: the real host over the real vault stores, with credential opens counted. */
async function studioConnections() {
  const google = fakeGoogle();
  const clock = { nowMs: () => Date.parse('2031-03-04T05:06:07.000Z'), nowIso: () => '2031-03-04T05:06:07.000Z' };
  const declared = await declaredConnections();
  expect(declared.refusals).toEqual([]);
  const web = declared.connections[0]!.clients.web!;
  const env: Record<string, string> = { [web.clientIdEnv]: 'studio-web-client', [web.clientSecretEnv!]: CLIENT_SECRET, STUDIO_RETURN_ORIGINS: SITE };
  const { vault } = createStudioVault({ counters: host.counters });
  const scope = ({ workspaceId }: { workspaceId: string }) => ({ workspaceId, kind: 'api-connection' as const, ownerKey: 'studio', principalId: null, binding: null });
  const policy: ApiConnectionVaultPolicy = { scope, recordFormat: 'studio-record', attemptFormat: 'studio-attempt', pluginStateFormat: 'studio-state',
    hashState: ({ state }) => createHash('sha256').update(state).digest('hex'), recordLabel: () => 'connection', attemptLabel: () => 'attempt',
    isOwnerReference: () => false, omittedNotice: ({ count }) => `${count} omitted` };
  const records = createApiConnectionVaultRecordStore({ vault, workspaceId: host.workspaceId, clock, policy });
  const pluginState = new Map<string, AgentPluginStateValue>([['products', { sheets: true }]]);
  const readerFor = () => ({ get: async ({ key }: { readonly key: string }) => pluginState.get(key) ?? null });
  const limiterFor = (profile: { windowSeconds: number; max: number; burst: number }) => createRateLimiter({ profile, clock, store: createMemoryCounterStore({}) });
  const api = createApiConnectionHost({
    workspaceId: host.workspaceId, clock, runtime: 'hosted', env, publicOrigin: () => SITE, callbackPath: '/studio/linked/return',
    messages: { callbackOriginsEnv: 'STUDIO_RETURN_ORIGINS', notConfigured: ({ label }) => `Studio: ${label} is not set up.`,
      missingReturnAddress: ({ label }) => `Studio has no return address for ${label}.`, unregisteredOrigin: ({ label }) => `Studio does not allow that origin for ${label}.`,
      noPublicOrigin: ({ label }) => `Studio has no address for ${label}.` },
    oauth,
    oauthHttp: { fetchFn: google.oauthFetch, guard: createOAuthUrlGuard({ assertAllowed: () => undefined }) },
    pluginHttp: google.pluginHttp, pluginState: { readerFor } as never, callbackInbox: createAdminSurfaceCallbackInbox({ now: () => clock.nowMs() }),
    startLoopback: startLoopbackAuthorizationReceiver,
    apiConnectionStorage: { records, tokensFor: ({ owner }) => {
      const tokens = createApiConnectionVaultTokenStore({ vault, records, clock, policy, owner });
      return { ...tokens, load: input => { host.counters.add({ name: 'credentialOpens' }); return tokens.load(input); } };
    } },
    loadDeclaredConnections: declaredConnections, createSharedConnections: () => { throw new Error('this host offers no shared connections'); },
    appIdentity: { clientDisplayName: 'Studio', softwareId: 'studio-host' },
    byoCredentials: { read: async () => null, refuse: () => { throw new Error('unused'); } },
    createLimiter: ({ profile }) => limiterFor(profile),
  });
  const connection = (await api.listConnections({ pluginId: PLUGIN_ID }))[0]!;
  const { connectionRef } = await api.statusOf({ connection });

  async function signIn() {
    let handoffId = '';
    await startApiConnectionSignIn({ host: api, connection, actorId: ADMIN, intent: 'connect', scopeSetIds: ['sheets'],
      signInLink: started => { handoffId = started.handoffId; return `${SITE}/studio/link`; },
      messages: { toolError: ({ message }) => message, sharedUnavailable: 'Studio: shared linking is not offered.' } });
    const handoff = api.signInHandoffs.take({ handoffId, actorId: ADMIN })!;
    const consented = google.consent(handoff.authorizationUrl);
    return api.serviceFor({ connection }).complete({ workspaceId: host.workspaceId, actorId: ADMIN, redirectUri: api.hostedCallbackUrl({ connection }),
      callbackParams: { state: consented.state, code: consented.code }, browserBinding: handoff.browserBinding });
  }
  return { google, api, connection, connectionRef, signIn, readerFor, limiterFor, clock };
}

/** Registers the shipped tools on the dispatcher with this host's approval owner. */
async function registerShippedTools(studio: Awaited<ReturnType<typeof studioConnections>>) {
  const cards: (readonly SurfaceCardDetail[])[] = [];
  let approve = true;
  const definition = defineAgentPluginToolContribution({ filename: await shippedFile('-agent-tools.json') });
  const registered = await registerAgentPluginExecutableTools({
    registry: host.dispatcher.registry,
    workspaceId: host.workspaceId,
    host: {
      loadContributions: () => loader.loadPluginContributionsFromSource({ plugin: shipped, definition }),
      connections: studio.api.toolConnections, http: studio.google.httpClient, limiter: studio.limiterFor({ windowSeconds: 60, max: 240, burst: 40 }),
      state: studio.readerFor, apiOrigins: studio.api.apiOriginsFor, issuedTokens: createIssuedTokenMemories(), frozen: createFrozenConnectionAccounts(),
    },
    isActive: async () => true, authorize: async () => ({ allowed: true, reason: 'studio grant' }),
    applyApproval: ({ registration }, { disclose }) => ({ ...registration, handler: async (ctx, optional) => {
      cards.push(await disclose({ ctx }));
      return approve ? registration.handler(ctx, optional) : { cancelled: true };
    } }),
    withExtensionApprovalPolicy: ({ registration }) => registration,
    contributions: { definition, createRegistry: createPluginContributionRegistry, toolIdFor: pluginToolIdFor, buildRegistrations: buildPluginContributionToolRegistrations },
    connectionKey: ({ pluginId, connectionId }) => `${pluginId}:${connectionId}`, readApproval: { class: 'edit', confirmation: 'direct' },
    disclosureMessages: { withdrawn: 'Studio: tool withdrawn.', notConnected: 'Studio: sign in first.', accountLabel: 'Studio account', affectsLabel: 'Studio changes' },
  });
  expect(registered.refusals).toEqual([]);
  return { cards, decline: () => { approve = false; }, dispose: registered.dispose };
}

describe('moved classes in a neutral host: API connections and executable tools', () => {
  it('access token: issues a token for a connected plugin, with one credential open per lookup', async () => {
    const studio = await studioConnections();
    const tokens = studio.api.accessTokensFor({ pluginId: PLUGIN_ID });
    const target = { workspaceId: host.workspaceId, pluginId: PLUGIN_ID, connectionRef: studio.connectionRef };
    await expect(tokens.getAccessToken(target)).rejects.toMatchObject({ code: 'connection-not-found' });
    await studio.signIn();

    const before = host.counters.snapshot();
    expect(await studio.api.toolConnections.getAccessToken(target)).toBe(studio.google.state.issued[0]);
    const delta = host.counters.since({ before });
    expect(delta.credentialOpens).toBe(1);
    expect([delta.vaultListCalls, delta.trustedPackageScans]).toEqual([0, 0]);
    const again = host.counters.snapshot();
    await studio.api.toolConnections.getAccessToken(target);
    expect(host.counters.since({ before: again }).credentialOpens).toBe(1);
    // Another workspace gets nothing, and no credential is opened for it.
    const foreign = host.counters.snapshot();
    await expect(studio.api.toolConnections.getAccessToken({ ...target, workspaceId: 'elsewhere' })).rejects.toThrow();
    expect(host.counters.since({ before: foreign }).credentialOpens).toBe(0);
  });

  it('API connection host: calls a declared API connection with the saved credential', async () => {
    const studio = await studioConnections();
    await registerShippedTools(studio);
    const toolId = pluginToolIdFor({ pluginId: PLUGIN_ID, name: 'sheets_get' });
    const input = { connectionRef: studio.connectionRef, spreadsheetId: SHEET_ID };
    const disconnected = await host.dispatcher.dispatch({ toolId, input });
    expect(disconnected.result.status).not.toBe('completed');
    expect(studio.google.state.api).toEqual([]);

    await studio.signIn();
    studio.google.state.api.length = 0;
    const answered = await host.dispatcher.dispatch({ toolId, input });
    expect(answered.result.output).toEqual(SHEET);
    expect(studio.google.state.api).toEqual([{ method: 'GET', path: `/v4/spreadsheets/${SHEET_ID}` }]);
    expect(await studio.api.statusOf({ connection: studio.connection })).toMatchObject({ status: 'connected' });
    for (const secret of [...studio.google.state.issued, CLIENT_SECRET]) expect(JSON.stringify([disconnected.result, answered.result])).not.toContain(secret);
  });

  it('executable-tool host: runs p_<plugin>__<tool> with the plugin\'s own disclosure and approval', async () => {
    const studio = await studioConnections();
    await studio.signIn();
    const tools = await registerShippedTools(studio);
    const toolId = 'p_google_workspace__sheets_values_clear';
    expect(pluginToolIdFor({ pluginId: PLUGIN_ID, name: 'sheets_values_clear' })).toBe(toolId);
    const input = { connectionRef: studio.connectionRef, spreadsheetId: SHEET_ID, range: 'Sheet1!A1:B2' };
    studio.google.state.api.length = 0;
    const approved = await host.dispatcher.dispatch({ toolId, input });
    expect(approved.result.status).toBe('completed');
    expect(studio.google.state.api.map(call => call.method)).toEqual(['POST']);
    expect(tools.cards).toHaveLength(1);
    expect(tools.cards[0]![0]).toEqual({ label: 'Studio account', value: 'reader@example.test' });
    expect(tools.cards[0]!.map(row => row.label)).toContain('Studio changes');

    // Neither a read nor an ordinary write asks: a card is for what deletes.
    await host.dispatcher.dispatch({ toolId: 'p_google_workspace__sheets_get', input: { connectionRef: studio.connectionRef, spreadsheetId: SHEET_ID } });
    const created = await host.dispatcher.dispatch({ toolId: 'p_google_workspace__sheets_create', input: { connectionRef: studio.connectionRef, title: 'Studio plan' } });
    expect(created.result.output).toMatchObject({ spreadsheetId: 'new-sheet' });
    expect(tools.cards).toHaveLength(1);

    tools.decline();
    studio.google.state.api.length = 0;
    const declined = await host.dispatcher.dispatch({ toolId, input });
    expect(declined.result.output).toEqual({ cancelled: true });
    expect(studio.google.state.api).toEqual([]);
    expect(tools.cards).toHaveLength(2);
    tools.dispose();
    expect(host.dispatcher.registry.list({}).filter(descriptor => descriptor.id.startsWith('p_google_workspace__'))).toEqual([]);
  });
});
