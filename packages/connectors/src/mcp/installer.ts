/**
 * @file `ConnectorInstaller` over the existing `@jini-ai/mcp` hosted federation store.
 *
 * This is an adapter, not a second connection system: a connect is one
 * `saveExternalMcpServer` write (the same validated row the admin form writes),
 * a list is `ExternalMcpServerRepoPort.listByWorkspaceId`, a disconnect is the
 * store's `deleteExternalMcpServer` plus the sign-in service's own
 * `disconnect`. OAuth is not re-implemented either: when a listing needs it, the
 * row is saved and the host's `ExternalMcpOAuthService.beginConnect` starts the
 * real sign-in, whose URL is what the caller gets back.
 */

import type { Clock, UUID } from '@jini-ai/core/primitives';
import type { KeyringPort, SecretSealerPort } from '@jini-ai/core/contracts/vault';
import type { ExternalMcpServerRecord, ExternalMcpServerRepoPort, SaveExternalMcpServerInput } from '@jini-ai/core/contracts/hosted-mcp';
import type { ExternalMcpOAuthService } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import {
  deleteExternalMcpServer,
  externalMcpRecordHasStaticAccessToken,
  resolveExternalMcpAuthMode,
  resolveExternalMcpOAuthStatus,
  saveExternalMcpServer,
} from '@jini-ai/mcp/federation/hosted';
import type { HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { ConnectorError } from '../core/errors.js';
import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { connectorServerId } from '../core/server-id.js';
import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectResult, ConnectorInstaller, ConnectorListing, InstalledConnector } from '../ports/index.js';

type LocalConnectorLaunch = { command: string; args?: readonly string[] };

export interface McpFederationInstallerDeps {
  readonly workspaceId: UUID;
  /** The authenticated principal making the connection change. */
  readonly principalId: string;
  /** The same repository instance the hosted store and sign-in service receive. */
  readonly repo: ExternalMcpServerRepoPort;
  readonly sealer: SecretSealerPort;
  readonly keyring: KeyringPort;
  readonly clock: Clock;
  /** Host-bound store ports (credential policy, settings link, vault service). */
  readonly ports: HostedMcpStorePorts;
  /** The host's sign-in service, when OAuth connectors are offered. */
  readonly oauth?: Pick<ExternalMcpOAuthService, 'beginConnect' | 'disconnect'> | undefined;
  /** Enable local (stdio) listings; refused by default. */
  readonly allowLocal?: boolean;
  /** Launch command for an allowed local listing. Without one the listing is refused. */
  readonly localLaunch?: (input: { listing: ConnectorListing }) => LocalConnectorLaunch | undefined;
  /** Token for a header-authenticated remote, stored as the row's static credential. */
  readonly headerToken?: (input: { listing: ConnectorListing }) => string | undefined;
  /** Remote tool names admitted for a newly saved connection. Empty keeps the default deny. */
  readonly allowedToolNames?: readonly string[];
}

type OAuthStart = Awaited<ReturnType<ExternalMcpOAuthService['beginConnect']>>;

function localNotAllowed({ listing }: { listing: ConnectorListing }): ConnectorError {
  return new ConnectorError({
    code: 'CONNECTOR_LOCAL_NOT_ALLOWED',
    message: `connector '${listing.id}' is a local (stdio) server; this host does not allow local connectors`,
  });
}

function missingLaunch({ listing }: { listing: ConnectorListing }): ConnectorError {
  return new ConnectorError({
    code: 'CONNECTOR_NOT_FOUND',
    message: `connector '${listing.id}' has no local launch command on this host`,
  });
}

function notInstalled({ id }: { id: string }): ConnectorError {
  return new ConnectorError({
    code: 'CONNECTOR_NOT_FOUND',
    message: `connector '${id}' is not installed`,
  });
}

function authUrlOf({ start }: { start: OAuthStart }): string {
  return start.kind === 'redirect_required'
    ? start.authorizationUrl
    : start.verificationUriComplete ?? start.verificationUri;
}

// An existing row can be resumed only for the same canonical endpoint or local command and arguments.
export function matchesConnectorTarget({ existing, listing, launch }: {
  existing: Pick<ExternalMcpServerRecord, 'transport' | 'url' | 'command' | 'args'>;
  listing: Pick<ConnectorListing, 'transport' | 'remoteUrl'>;
  launch: LocalConnectorLaunch | undefined;
}): boolean {
  return listing.transport === 'remote'
    ? existing.transport === 'streamable_http' && listing.remoteUrl !== undefined &&
      URL.canParse(listing.remoteUrl) && existing.url === new URL(listing.remoteUrl).href
    : existing.transport === 'stdio' && launch !== undefined &&
      existing.command === launch.command && existing.args === JSON.stringify(launch.args ?? []);
}

// Translate the listing's authentication choice into the hosted store's credential fields.
export function connectorStoreAuthFields(auth: ConnectorListing['auth'], headerToken: string | undefined) {
  const authMode: SaveExternalMcpServerInput['authMode'] = auth === 'oauth' ? 'oauth' : auth === 'headers' ? 'static_env' : 'none';
  return {
    authMode,
    ...(headerToken === undefined ? {} : { accessToken: headerToken }),
    ...(auth === 'oauth' ? { oauth: {} } : {}),
  };
}

// Shape the shared store input without coupling it to transport launch or authentication callbacks.
export function connectorStoreInput({ listing, serverId, launch, headerToken, deps }: {
  listing: ConnectorListing;
  serverId: string;
  launch: LocalConnectorLaunch | undefined;
  headerToken: string | undefined;
  deps: Pick<McpFederationInstallerDeps, 'workspaceId' | 'principalId' | 'allowedToolNames'>;
}): SaveExternalMcpServerInput {
  const { authMode, ...credentials } = connectorStoreAuthFields(listing.auth, headerToken);
  return {
    workspaceId: deps.workspaceId,
    serverId,
    label: listing.title,
    transport: listing.transport === 'remote' ? 'streamable_http' : 'stdio',
    authMode,
    enabled: true,
    command: launch?.command ?? '',
    url: listing.remoteUrl ?? '',
    args: launch?.args?.join(' ') ?? '',
    allowedToolNames: (deps.allowedToolNames ?? []).join(','),
    writeAllowedToolNames: '',
    principalId: deps.principalId,
    ...credentials,
  };
}

/**
 * Creates the installer.
 *
 * @param deps - Host-bound ports plus the workspace and principal the writes
 *   happen under. `repo` must be the instance the sign-in service also gets.
 * @returns A `ConnectorInstaller` that never opens its own connection: MCP's
 *   federation does that from the saved row.
 * @complexity O(1) per call plus the store's own work.
 */
export function createMcpFederationInstaller(deps: McpFederationInstallerDeps): ConnectorInstaller {
  function storeDeps(): Parameters<typeof saveExternalMcpServer>[0] {
    return { repo: deps.repo, sealer: deps.sealer, keyring: deps.keyring, clock: deps.clock, ...deps.ports };
  }

  async function beginOAuth({ serverId }: { serverId: string }): Promise<ConnectResult> {
    if (deps.oauth === undefined) return { status: 'needs_auth', serverId };
    const start = await deps.oauth.beginConnect({ serverId, delivery: 'hosted' });
    return { status: 'needs_auth', serverId, authUrl: authUrlOf({ start }) };
  }

  async function resume({
    existing,
    serverId,
    listing,
  }: {
    existing: ExternalMcpServerRecord;
    serverId: string;
    listing: ConnectorListing;
  }): Promise<ConnectResult> {
    const launch = listing.transport === 'local' ? deps.localLaunch?.({ listing }) : undefined;
    if (!matchesConnectorTarget({ existing, listing, launch })) {
      throw new ConnectorError({
        code: 'CONNECTOR_ID_CONFLICT',
        message: `connector '${listing.id}' conflicts with a different target stored as '${serverId}'`,
      });
    }
    if (resolveExternalMcpAuthMode(existing) === 'oauth') {
      if (resolveExternalMcpOAuthStatus(existing) === 'connected') return { status: 'connected', serverId };
      return beginOAuth({ serverId });
    }
    // A header-authenticated row saved before the host could supply a token is
    // stored but not usable; do not report it as connected.
    if (listing.auth === 'headers' && !externalMcpRecordHasStaticAccessToken(existing)) {
      return { status: 'needs_auth', serverId };
    }
    return { status: 'connected', serverId };
  }

  async function save({ listing, serverId }: { listing: ConnectorListing; serverId: string }): Promise<ConnectResult> {
    const launch = listing.transport === 'local' ? deps.localLaunch?.({ listing }) : undefined;
    if (listing.transport === 'local' && launch === undefined) throw missingLaunch({ listing });
    const headerToken = listing.auth === 'headers' ? deps.headerToken?.({ listing }) : undefined;
    // The hosted store refuses a remote static credential without a token, so
    // do not write a half-configured row: report the missing credential instead.
    if (listing.auth === 'headers' && headerToken === undefined) return { status: 'needs_auth', serverId };
    const input = connectorStoreInput({ listing, serverId, launch, headerToken, deps });
    await saveExternalMcpServer(storeDeps(), input);
    if (listing.auth === 'oauth') return beginOAuth({ serverId });
    return { status: 'connected', serverId };
  }

  return {
    async connect(request: { listing: ConnectorListing } | { url: string }): Promise<ConnectResult> {
      const listing = 'listing' in request ? normalizeConnectorEndpoint(request.listing) : connectorListingFromUrl({ url: request.url });
      if (listing.transport === 'local' && deps.allowLocal !== true) throw localNotAllowed({ listing });
      const serverId = connectorServerId({
        listingId: listing.id,
        ...(listing.source === 'url' && listing.remoteUrl !== undefined ? { endpoint: listing.remoteUrl } : {}),
      });
      const existing = await deps.repo.findByServerId({ workspaceId: deps.workspaceId, serverId });
      if (existing !== null) return resume({ existing, serverId, listing });
      return save({ listing, serverId });
    },

    async list(): Promise<InstalledConnector[]> {
      const rows = await deps.repo.listByWorkspaceId(deps.workspaceId);
      return rows.map((row) => ({
        id: row.serverId,
        title: row.label ?? row.serverId,
        transport: row.transport === 'stdio' ? 'local' : 'remote',
        url: row.url,
        auth: row.authMode === 'oauth' ? 'oauth' : row.authMode === 'static_env' ? 'headers' : 'none',
        status: row.authMode === 'oauth' && resolveExternalMcpOAuthStatus(row) !== 'connected' ? 'needs_auth' : 'connected',
      }));
    },

    async disconnect(id: string): Promise<void> {
      const existing = await deps.repo.findByServerId({ workspaceId: deps.workspaceId, serverId: id });
      if (existing === null) throw notInstalled({ id });
      if (deps.oauth !== undefined && resolveExternalMcpAuthMode(existing) === 'oauth') {
        await deps.oauth.disconnect({ serverId: id });
      }
      const deleted = await deleteExternalMcpServer({ repo: deps.repo }, { workspaceId: deps.workspaceId, serverId: id });
      if (!deleted) throw notInstalled({ id });
    },
  };
}
