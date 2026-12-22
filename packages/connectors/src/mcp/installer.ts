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

import { RecordVersionConflictError } from '@jini-ai/core/optimistic-concurrency';
import type { Clock, UUID } from '@jini-ai/core/primitives';
import type { KeyringPort, SecretSealerPort } from '@jini-ai/core/contracts/vault';
import type { ExternalMcpServerRecord, ExternalMcpServerRepoPort, SaveExternalMcpServerInput } from '@jini-ai/core/contracts/hosted-mcp';
import type { ExternalMcpOAuthService } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import {
  applyExternalMcpAccess,
  deleteExternalMcpServer,
  externalMcpAccessSnapshot,
  readExternalMcpToolGrants,
  externalMcpRecordHasStaticAccessToken,
  ExternalMcpValidationError,
  joinArgs,
  parseArgs,
  resolveExternalMcpAuthMode,
  resolveExternalMcpOAuthStatus,
  saveExternalMcpServer,
} from '@jini-ai/mcp/federation/hosted';
import type { HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { CONNECTOR_ERROR_CODES, ConnectorError, type ConnectorErrorCode } from '../core/errors.js';
import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { connectorServerId } from '../core/server-id.js';
import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectResult, ConnectorInstaller, ConnectorListing, InstalledConnector } from '../ports/index.js';

type LocalConnectorLaunch = { command: string; args?: readonly string[] };
type InstallTarget = { listing: ConnectorListing; serverId: string; launch: LocalConnectorLaunch | undefined };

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
  /**
   * The host's say on a typed address. A returned string refuses it and is shown as written.
   * Plain http is accepted only where `ports.allowLanHttp` approves the address.
   */
  readonly checkUrl?: (input: { url: string }) => string | undefined | Promise<string | undefined>;
  /**
   * The host's public OAuth callback for a connection, from its own configuration and
   * never from caller input. Redirect-based sign-in fails without it; device codes do not need it.
   */
  readonly redirectUri?: (input: { serverId: string }) => string | undefined | Promise<string | undefined>;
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

// Keeps the sign-in service's code in the typed field instead of only inside the message.
function signInError(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  const known = CONNECTOR_ERROR_CODES.find((item): item is ConnectorErrorCode => item === code && item.startsWith('OAUTH_'));
  if (known === undefined) return error;
  return new ConnectorError({ code: known, message: (error as Error).message, cause: error });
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

const STORE_AUTH_MODE = { oauth: 'oauth', headers: 'static_env', none: 'none' } as const;
const CONNECTOR_AUTH_MODE = { oauth: 'oauth', static_env: 'headers', none: 'none' } as const;

function connectionStatus(row: ExternalMcpServerRecord): InstalledConnector['status'] {
  // Disabled rows take precedence over the stored credential state.
  if (!row.enabled) return 'disabled';
  const mode = resolveExternalMcpAuthMode(row);
  if (mode === 'oauth') return resolveExternalMcpOAuthStatus(row) === 'connected' ? 'connected' : 'needs_auth';
  // A header-authenticated row saved before the host could supply a token is
  // stored but not usable; do not report it as connected.
  if (mode === 'static_env') return externalMcpRecordHasStaticAccessToken(row) ? 'connected' : 'needs_auth';
  return 'connected';
}

function assertSupportedHeaders(listing: ConnectorListing): void {
  // The hosted remote transport can only populate Authorization using a bearer token.
  const missing = listing.requiredHeaders.filter((name) => listing.auth === 'none' || name.toLowerCase() !== 'authorization');
  if (missing.length > 0) {
    throw new ConnectorError({
      code: 'CONNECTOR_UNSUPPORTED_HEADERS',
      message: 'the hosted connector cannot supply required headers: ' + missing.join(', '),
    });
  }
}

function encodeLaunchArgs(args: readonly string[]): string {
  // A NUL is legal in the input field but cannot be passed to the child process.
  if (args.some((arg) => arg.includes('\0'))) {
    throw new ConnectorError({ code: 'CONNECTOR_INVALID_ARGUMENTS', message: 'local connector arguments must not contain NUL characters' });
  }
  const raw = joinArgs({ args });
  let parsed: string[];
  try {
    parsed = parseArgs({ raw });
  } catch (error) {
    // The hosted parser supplies a value-free validation message.
    if (!(error instanceof ExternalMcpValidationError)) throw error;
    throw new ConnectorError({ code: 'CONNECTOR_INVALID_ARGUMENTS', message: 'local connector arguments are invalid: ' + error.message });
  }
  // The text field cannot represent every possible literal double quote.
  if (parsed.length !== args.length || parsed.some((arg, index) => arg !== args[index])) {
    throw new ConnectorError({ code: 'CONNECTOR_INVALID_ARGUMENTS', message: 'the hosted argument field cannot preserve the supplied local connector arguments' });
  }
  return raw;
}

// Translate the listing's authentication choice into the hosted store's credential fields.
export function connectorStoreAuthFields(auth: ConnectorListing['auth'], headerToken: string | undefined) {
  const authMode = STORE_AUTH_MODE[auth];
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
    expectedVersion: 0,
    command: launch?.command ?? '',
    url: listing.remoteUrl ?? '',
    args: encodeLaunchArgs(launch?.args ?? []),
    allowedToolNames: (deps.allowedToolNames ?? []).join(','),
    writeAllowedToolNames: '',
    principalId: deps.principalId,
    ...credentials,
  };
}

function assertResumable(existing: ExternalMcpServerRecord, { serverId, listing, launch }: InstallTarget): void {
  if (!matchesConnectorTarget({ existing, listing, launch })) {
    throw new ConnectorError({
      code: 'CONNECTOR_ID_CONFLICT',
      message: "connector '" + listing.id + "' conflicts with a different target stored as '" + serverId + "'",
    });
  }
  const mode = resolveExternalMcpAuthMode(existing);
  // Credentials already stored for a connection are bound to its configured mode.
  if (mode !== STORE_AUTH_MODE[listing.auth]) {
    throw new ConnectorError({
      code: 'CONNECTOR_AUTH_MODE_CONFLICT',
      message: "connector '" + serverId + "' uses " + mode + ' authentication in settings; the listing requires ' + STORE_AUTH_MODE[listing.auth],
    });
  }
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
    const redirectUri = await deps.redirectUri?.({ serverId });
    const start = await deps.oauth
      .beginConnect({ serverId, delivery: 'hosted', ...(redirectUri === undefined ? {} : { redirectUri }) })
      .catch((error: unknown) => {
        throw signInError(error);
      });
    return { status: 'needs_auth', serverId, authUrl: authUrlOf({ start }) };
  }

  function resume(existing: ExternalMcpServerRecord, target: InstallTarget): Promise<ConnectResult> {
    assertResumable(existing, target);
    const { listing, serverId } = target;
    const status = connectionStatus(existing);
    if (status === 'needs_auth' && listing.auth === 'oauth') return beginOAuth({ serverId });
    return Promise.resolve({ status, serverId });
  }

  function findExisting(serverId: string): Promise<ExternalMcpServerRecord | null> {
    return deps.repo.findByServerId({ workspaceId: deps.workspaceId, serverId });
  }

  async function save(target: InstallTarget): Promise<ConnectResult> {
    const { listing, serverId, launch } = target;
    const headerToken = listing.auth === 'headers' ? deps.headerToken?.({ listing }) : undefined;
    // The hosted store refuses a remote static credential without a token, so
    // do not write a half-configured row: report the missing credential instead.
    if (listing.auth === 'headers' && headerToken === undefined) return { status: 'needs_auth', serverId };
    const input = connectorStoreInput({ listing, serverId, launch, headerToken, deps });
    try {
      await saveExternalMcpServer(storeDeps(), input);
    } catch (error) {
      // Only a create conflict can be reconciled against the record that won the write.
      if (!(error instanceof RecordVersionConflictError)) throw error;
      const existing = await findExisting(serverId);
      // A concurrent deletion can leave no record to resume.
      if (existing === null) throw error;
      return resume(existing, target);
    }
    if (listing.auth === 'oauth') return beginOAuth({ serverId });
    return { status: 'connected', serverId };
  }

  function resolveLaunch(listing: ConnectorListing): LocalConnectorLaunch | undefined {
    if (listing.transport === 'remote') return undefined;
    if (deps.allowLocal !== true) throw localNotAllowed({ listing });
    const launch = deps.localLaunch?.({ listing });
    if (launch === undefined) throw missingLaunch({ listing });
    // Use the same host-approved argv for both the write and any conflict check.
    return { command: launch.command.trim(), args: [...(launch.args ?? [])] };
  }

  // Typed addresses only: the host may refuse one, or admit plain http through its LAN policy.
  async function listingForAddress(url: string): Promise<ConnectorListing> {
    const refusal = await deps.checkUrl?.({ url });
    if (refusal !== undefined) throw new ConnectorError({ code: 'CONNECTOR_URL_REFUSED', message: refusal });
    const address = url.trim();
    const allowPlainHttp = URL.canParse(address) && deps.ports.allowLanHttp?.({ url: new URL(address).href }) === true;
    return connectorListingFromUrl({ url }, { allowPlainHttp });
  }

  return {
    async connect(request: { listing: ConnectorListing } | { url: string }): Promise<ConnectResult> {
      const listing = 'listing' in request ? normalizeConnectorEndpoint(request.listing) : await listingForAddress(request.url);
      const launch = resolveLaunch(listing);
      // Only remote transports have HTTP header requirements.
      if (listing.transport === 'remote') assertSupportedHeaders(listing);
      const serverId = connectorServerId({
        listingId: listing.id,
        ...(listing.source === 'url' && listing.remoteUrl !== undefined ? { endpoint: listing.remoteUrl } : {}),
      });
      const target = { listing, serverId, launch };
      const existing = await findExisting(serverId);
      if (existing !== null) return resume(existing, target);
      return save(target);
    },

    async list(): Promise<InstalledConnector[]> {
      const rows = await deps.repo.listByWorkspaceId(deps.workspaceId);
      return rows.map((row) => ({
        id: row.serverId,
        title: row.label ?? row.serverId,
        transport: row.transport === 'stdio' ? 'local' : 'remote',
        url: row.url,
        auth: CONNECTOR_AUTH_MODE[resolveExternalMcpAuthMode(row)],
        status: connectionStatus(row),
      }));
    },

    // Only the access columns are written, so credentials and tool grants survive the switch.
    async setEnabled(id: string, enabled: boolean): Promise<void> {
      const existing = await findExisting(id);
      if (existing === null) throw notInstalled({ id });
      await applyExternalMcpAccess({
        repo: deps.repo,
        clock: deps.clock,
        workspaceId: deps.workspaceId,
        serverId: id,
        expected: externalMcpAccessSnapshot({ record: existing }),
        access: { enabled, ...readExternalMcpToolGrants(existing) },
        principalId: deps.principalId,
      });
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
