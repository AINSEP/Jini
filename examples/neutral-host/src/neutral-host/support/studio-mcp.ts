/**
 * The host's hosted-MCP wiring: the real store (`InMemoryExternalMcpServerRepo` and its envelope
 * module), the real sign-in service over `@jini-ai/oauth`, and an in-process fake authorization
 * server. Only the fake answers requests; nothing reaches a network.
 */
import { createHash } from 'node:crypto';
import * as hosted from '@jini-ai/mcp/federation/hosted';
import type { HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { createDeviceAuthorizationStore, createHostedMcpSignInService, type HostedMcpSignInPorts } from '@jini-ai/integrations/api-connections/hosted-mcp';
import {
  createIssuerBoundDiscoveryPolicy, createOAuthUrlGuard, defaultOAuthMessages, isOAuthError, OAuthError, oauthFlowOperations, type OAuthFetch,
} from '@jini-ai/oauth';
import { formatAad } from '@jini-ai/platform/secrets';
import { SecretsVaultService, InMemoryVaultRepo } from '@jini-ai/platform/secrets/credential-sets';
import type { CostCounters } from './counters.ts';
import { createStudioCipher, studioMetaParsers } from './studio-vault.ts';
import { NEUTRAL_WORKSPACE_ID } from './host.ts';

export const STUDIO_ORIGIN = 'https://studio.example.test';
export const STUDIO_CALLBACK = `${STUDIO_ORIGIN}/studio/linked/return`;
const IDP = 'https://auth.calendly.test';

class StudioInputError extends Error { constructor(message: string, readonly field: string) { super(message); } }

/** The host's own credential policy and settings wording around the real vault service. */
export const studioStorePorts: HostedMcpStorePorts = {
  vault: {
    createMemoryRepo: () => new InMemoryVaultRepo({}),
    createService: deps => new SecretsVaultService(deps),
  },
  vaultErrors: { create: ({ code }) => new Error(`studio vault: ${code}`) },
  metaParsers: () => studioMetaParsers,
  assertFreeField: ({ value, field }) => { if (value.startsWith('sk-')) throw new StudioInputError('Studio: keep keys out of plain fields.', field); },
  credential: {
    normalize: ({ value, field = 'token' }) => { if (typeof value !== 'string' || value.trim() === '') throw new StudioInputError('Studio: empty token.', field); return value.trim(); },
    assert: ({ value }) => { if (typeof value !== 'string' || /\s/.test(value)) throw new StudioInputError('Studio: token has spaces.', 'token'); },
    hint: ({ token }) => ({ length: token.length, last4: token.length >= 12 ? token.slice(-4) : null }),
    messages: { env: 'Studio: bad env.', ascii: 'Studio: ascii only.', storage: 'Studio: vault offline.', blank: 'Studio: blank env.', url: 'Studio: bad url.' },
    limit: 4096,
    InputError: StudioInputError,
  },
  settingsLink: 'Studio console › Linked tools',
  reauthRequiredCode: 'STUDIO_RELINK_REQUIRED',
};

class StudioRelinkError extends Error {
  readonly code = 'STUDIO_RELINK_REQUIRED';
  constructor(serverId: string) { super(`"${serverId}" needs to be linked again. Do not retry this tool.`); }
}

/** A fake authorization server: RFC 9728/8414 discovery, dynamic registration and a PKCE code exchange. */
function fakeAuthorizationServer() {
  const state = { requests: [] as string[], issued: [] as string[], revoked: [] as string[] };
  const grants = new Map<string, { challenge: string | null; redirectUri: string | null }>();
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchFn: OAuthFetch = async ({ url }, init) => {
    const href = new URL(String(url));
    state.requests.push(`${href.host}${href.pathname}`);
    if (href.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return json(200, { resource: `${href.origin}`, authorization_servers: [IDP] });
    }
    if (href.origin !== IDP) return json(404, {});
    if (href.pathname === '/.well-known/oauth-authorization-server') {
      return json(200, { issuer: IDP, authorization_endpoint: `${IDP}/authorize`, token_endpoint: `${IDP}/token`, registration_endpoint: `${IDP}/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'] });
    }
    if (href.pathname === '/register') return json(201, { client_id: 'studio-dynamic-client' });
    if (href.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      const grant = grants.get(form.get('code') ?? '');
      const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
      if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) return json(400, { error: 'invalid_grant' });
      const accessToken = `fake-access-${state.issued.length + 1}-${'a'.repeat(24)}`;
      state.issued.push(accessToken);
      return json(200, { access_token: accessToken, refresh_token: `fake-refresh-${'b'.repeat(24)}`, token_type: 'Bearer', expires_in: 3600 });
    }
    return json(404, {});
  };
  /** The person approving at the provider: returns the callback's query parameters. */
  const consent = (authorizationUrl: string) => {
    const url = new URL(authorizationUrl);
    const code = `fake-code-${grants.size + 1}`;
    grants.set(code, { challenge: url.searchParams.get('code_challenge'), redirectUri: url.searchParams.get('redirect_uri') });
    return { code, state: url.searchParams.get('state') ?? '' };
  };
  return { state, fetchFn, consent };
}

export function createStudioMcp(required: { readonly counters: CostCounters }) {
  const { counters } = required;
  const clock = { now: Date.parse('2031-03-04T05:06:07.000Z'), nowMs() { return this.now; }, nowIso() { return new Date(this.now).toISOString(); } };
  const workspaceId = NEUTRAL_WORKSPACE_ID as never;
  const { keyring, sealer } = createStudioCipher({ counters });
  const repo = new hosted.InMemoryExternalMcpServerRepo(studioStorePorts);
  const server = fakeAuthorizationServer();
  const guard = createOAuthUrlGuard({ assertAllowed: () => undefined });
  const ports: HostedMcpSignInPorts = {
    flow: oauthFlowOperations,
    errors: {
      oauth: input => new OAuthError(input),
      isOAuthError: (error): error is OAuthError => isOAuthError({ value: error }),
      validation: (message, field) => new hosted.ExternalMcpValidationError(message, field),
      isUnconfigured: error => error instanceof hosted.ExternalMcpSecretStoreUnconfiguredError,
      reauthRequired: ({ serverId }) => new StudioRelinkError(serverId),
    },
    store: {
      openPayload: (open, record) => hosted.openExternalMcpOAuthPayload({ sealer: open, ...studioStorePorts }, record),
      sealPayload: (deps, identity, payload) => hosted.sealExternalMcpOAuthPayload({ deps: { ...deps, ...studioStorePorts }, identity, payload }),
    },
    projections: { authMode: hosted.resolveExternalMcpAuthMode, oauthStatus: hosted.resolveExternalMcpOAuthStatus },
    aad: { format: formatAad },
    signInLink: ({ serverId, callbackUrl }) => `${STUDIO_ORIGIN}/studio/link/${encodeURIComponent(serverId)}?back=${encodeURIComponent(callbackUrl)}`,
    registrationIdentity: { softwareId: 'studio-agent', clientName: record => `Studio ${record.label ?? record.serverId}`, sharedClientName: 'Studio' },
    oauthMessages: defaultOAuthMessages,
    discoveryPolicy: ({ guard: urlGuard }) => createIssuerBoundDiscoveryPolicy({}, { guard: urlGuard }),
    withCopy: async ({ call }) => call(),
    copy: {
      actions: { noProvider: 'Pick a provider.', noClientId: 'Add a client id.', chooseGrant: 'Choose a sign-in method.',
        noRegistration: 'Add a client id.', restartDevice: 'Start linking again.', restartShared: 'Start linking again.' },
      noSupportedGrant: ({ serverId }) => `Studio cannot sign in to ${serverId}.`,
      noPublicOrigin: ({ serverId }) => `Studio has no public address for ${serverId}.`,
      sharedLocalOnly: 'Studio: shared linking is not offered.', sharedUnavailable: 'Studio: shared link unavailable.', sharedOwnerOnly: 'Studio: owner only.',
    },
    log: { postConnectFailed: () => {} },
  };
  const signIn = createHostedMcpSignInService({ workspaceId, repo, sealer, keyring, clock, devices: createDeviceAuthorizationStore(),
    httpPorts: { fetchFn: server.fetchFn, guard }, ports });
  const storeDeps = { repo, sealer, keyring, clock, ...studioStorePorts };
  const rosterChanges: unknown[] = [];
  /** The MCP port the plugin bodies provision and grant through: this one store, never a copy. */
  const mcp = {
    repo,
    saveServer: (input: Parameters<typeof hosted.saveExternalMcpServer>[1]) => hosted.saveExternalMcpServer(storeDeps, input),
    applyAccess: (input: Omit<Parameters<typeof hosted.applyExternalMcpAccess>[0], 'repo' | 'clock'>) => hosted.applyExternalMcpAccess({ ...input, repo, clock }),
    classifyError: ({ error }: { error: unknown }) => error instanceof hosted.ExternalMcpValidationError ? 'validation' as const
      : error instanceof hosted.ExternalMcpSecretStoreUnconfiguredError ? 'unconfigured' as const : 'other' as const,
    notifyRosterChanged: async (input: unknown) => { rosterChanges.push(input); },
    projections: hosted.hostedMcpProjections,
  };
  const row = (serverId: string) => repo.findByServerId({ workspaceId, serverId });
  /** The browser hop: the host route behind the card's link asks for the provider URL, the person
   *  approves there, and the host's callback finishes the exchange. */
  async function completeSignIn(required: { readonly serverId: string }, optional: { readonly state?: string } = {}) {
    const browserBinding = 'studio-browser-1';
    const started = await signIn.beginConnect({ serverId: required.serverId, redirectUri: STUDIO_CALLBACK, browserBinding });
    if (started.kind !== 'redirect_required') throw new Error(`unexpected sign-in start: ${started.kind}`);
    const consented = server.consent(started.authorizationUrl);
    await signIn.completeAuthorizationCallback({ serverId: required.serverId, redirectUri: STUDIO_CALLBACK, browserBinding,
      params: { code: consented.code, state: optional.state ?? consented.state } });
  }
  return { clock, workspaceId, keyring, sealer, repo, server, signIn, storeDeps, mcp, rosterChanges, row, completeSignIn };
}

export type StudioMcp = ReturnType<typeof createStudioMcp>;
