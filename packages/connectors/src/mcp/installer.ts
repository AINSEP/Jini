/**
 * @file `ConnectorInstaller` over a `ConnectorStore`, by default the existing
 * `@jini-ai/mcp` hosted federation store.
 *
 * This is an adapter, not a second connection system: in the default store a connect is one
 * `saveExternalMcpServer` write (the same validated row the admin form writes),
 * a list is `ExternalMcpServerRepoPort.listByWorkspaceId`, a disconnect is the
 * store's `deleteExternalMcpServer` plus the sign-in service's own
 * `disconnect`. OAuth is not re-implemented either: when a server needs it, the
 * row is saved and the host's `ExternalMcpOAuthService.beginConnect` starts the
 * real sign-in, whose URL is what the caller gets back.
 */

import type { OAuthHttpPorts } from '@jini-ai/core/contracts/oauth';
import type { ExternalMcpOAuthService } from '@jini-ai/core/contracts/site/api-connections-hosted-mcp';
import type { HostedMcpStorePorts } from '@jini-ai/mcp/federation/hosted';
import { CONNECTOR_ERROR_CODES, ConnectorError, type ConnectorErrorCode } from '../core/errors.js';
import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { connectorServerId } from '../core/server-id.js';
import { normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectResult, ConnectorInstaller, ConnectorListing, InstalledConnector } from '../ports/index.js';
import { probeConnectorAuth, type DiscoverResourceMetadata } from './auth-probe.js';
import { createConnectionChecks, type CheckConnectorConnection } from './connection-check.js';
import { createHostedConnectorStore } from './store.js';
import type { ConnectorStore, ConnectorStoreCreate, ConnectorStoreRow, HostedConnectorStoreDeps, LocalConnectorLaunch } from './store.js';

export { connectorStoreAuthFields, connectorStoreInput } from './store.js';

type InstallTarget = { listing: ConnectorListing; serverId: string; launch: LocalConnectorLaunch | undefined };

interface McpFederationInstallerOptions {
  /**
   * Outbound HTTP and URL policy, the same pair the sign-in service uses. A server that does not
   * state its sign-in is asked through these before anything is saved.
   */
  readonly http?: OAuthHttpPorts | undefined;
  /** Bind `discoverProtectedResourceMetadata` from `@jini-ai/oauth`; that same question may need it. */
  readonly discoverResourceMetadata?: DiscoverResourceMetadata | undefined;
  /** The host's LAN policy for plain-http addresses. Defaults to `ports.allowLanHttp`. */
  readonly allowLanHttp?: HostedMcpStorePorts['allowLanHttp'];
  /** The host's sign-in service, when OAuth connectors are offered. */
  readonly oauth?: Pick<ExternalMcpOAuthService, 'beginConnect' | 'disconnect'> | undefined;
  /**
   * The host's say on a typed address. A returned string refuses it and is shown as written.
   * Plain http is accepted only where the LAN policy approves the address.
   */
  readonly checkUrl?: (input: { url: string }) => string | undefined | Promise<string | undefined>;
  /**
   * The host's public OAuth callback for a connection, from its own configuration and
   * never from caller input. Redirect-based sign-in fails without it; device codes do not need it.
   */
  readonly redirectUri?: (input: { serverId: string }) => string | undefined | Promise<string | undefined>;
  /**
   * Tests a saved server, usually `probeExternalMcpServer`. Enables `check`, which is how a
   * connection reads `offline` or `error`.
   */
  readonly checkConnection?: CheckConnectorConnection;
  /** Enable local (stdio) listings; refused by default. */
  readonly allowLocal?: boolean;
  /** Launch command for an allowed local listing. Without one the listing is refused. */
  readonly localLaunch?: (input: { listing: ConnectorListing }) => LocalConnectorLaunch | undefined;
  /** Token for a header-authenticated remote, stored as the row's static credential. */
  readonly headerToken?: (input: { listing: ConnectorListing }) => string | undefined;
  /** Remote tool names admitted for a newly saved connection. Empty keeps the default deny.
   *  Omitting this option enables every tool. */
  readonly allowedToolNames?: readonly string[];
}

/** A host either supplies its own `store` or the pieces of the default hosted one. */
export type McpFederationInstallerDeps = McpFederationInstallerOptions &
  ((HostedConnectorStoreDeps & { readonly store?: undefined }) | { readonly store: ConnectorStore });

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
  existing: Pick<ConnectorStoreRow, 'transport' | 'url' | 'command' | 'args'>;
  listing: Pick<ConnectorListing, 'transport' | 'remoteUrl'>;
  launch: LocalConnectorLaunch | undefined;
}): boolean {
  return listing.transport === 'remote'
    ? existing.transport === 'streamable_http' && listing.remoteUrl !== undefined &&
      URL.canParse(listing.remoteUrl) && existing.url === new URL(listing.remoteUrl).href
    : existing.transport === 'stdio' && launch !== undefined &&
      existing.command === launch.command && existing.args === JSON.stringify(launch.args ?? []);
}

function connectionStatus(row: ConnectorStoreRow): 'connected' | 'needs_auth' | 'disabled' {
  // Disabled rows take precedence over the stored credential state.
  if (!row.enabled) return 'disabled';
  return row.authorized ? 'connected' : 'needs_auth';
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

function assertSameTarget(existing: ConnectorStoreRow, { serverId, listing, launch }: InstallTarget): void {
  if (!matchesConnectorTarget({ existing, listing, launch })) {
    throw new ConnectorError({
      code: 'CONNECTOR_ID_CONFLICT',
      message: "connector '" + listing.id + "' conflicts with a different target stored as '" + serverId + "'",
    });
  }
}

// A row saved as needing no sign-in, with nothing stored under it, can safely become an OAuth one.
function isUpgradable(existing: ConnectorStoreRow, listing: ConnectorListing): boolean {
  return existing.auth === 'none' && listing.auth === 'oauth' && !existing.hasCredentials;
}

// Credentials already stored for a connection are bound to its configured mode.
function assertAuthMode(existing: ConnectorStoreRow, { serverId, listing }: InstallTarget): void {
  if (existing.auth === listing.auth) return;
  throw new ConnectorError({
    code: 'CONNECTOR_AUTH_MODE_CONFLICT',
    message: "connector '" + serverId + "' uses " + existing.auth + ' authentication in settings; the listing requires ' + listing.auth,
  });
}

/** What every step of an install shares. */
interface InstallerContext {
  readonly deps: McpFederationInstallerDeps;
  readonly store: ConnectorStore;
  readonly allowLanHttp: HostedMcpStorePorts['allowLanHttp'];
  readonly checks: ReturnType<typeof createConnectionChecks>;
}

async function beginOAuth({ deps }: InstallerContext, { serverId }: { serverId: string }): Promise<ConnectResult> {
  if (deps.oauth === undefined) return { status: 'needs_auth', serverId };
  const redirectUri = await deps.redirectUri?.({ serverId });
  const start = await deps.oauth
    .beginConnect({ serverId, delivery: 'hosted', ...(redirectUri === undefined ? {} : { redirectUri }) })
    .catch((error: unknown) => {
      throw signInError(error);
    });
  return { status: 'needs_auth', serverId, authUrl: authUrlOf({ start }) };
}

async function probe({ deps, allowLanHttp }: InstallerContext, url: string): Promise<'oauth' | 'none'> {
  const approvedPlainHttp = new URL(url).protocol === 'http:' && allowLanHttp?.({ url }) === true;
  const { http, discoverResourceMetadata } = deps;
  if (!http || !discoverResourceMetadata) {
    throw new ConnectorError({
      code: 'CONNECTOR_PROBE_UNCONFIGURED',
      message: 'This host has not configured remote connector discovery.',
    });
  }
  return probeConnectorAuth({ url, http, discoverResourceMetadata, approvedPlainHttp }).catch((error: unknown) => {
    throw signInError(error);
  });
}

// A stated mode is used as given. An unstated one comes from a saved sign-in, else from the server.
async function resolveAuth(
  context: InstallerContext, listing: ConnectorListing, existing: ConnectorStoreRow | null,
): Promise<ConnectorStoreCreate['listing']> {
  const { auth } = listing;
  if (auth !== 'unknown') return { ...listing, auth };
  if (existing !== null && existing.auth !== 'none') return { ...listing, auth: existing.auth };
  if (listing.transport === 'local' || listing.remoteUrl === undefined) return { ...listing, auth: 'none' };
  return { ...listing, auth: await probe(context, listing.remoteUrl) };
}

async function resumeSignIn(
  context: InstallerContext, existing: ConnectorStoreRow, { serverId, auth }: { serverId: string; auth: ConnectorListing['auth'] },
): Promise<ConnectResult> {
  const { deps, checks } = context;
  if (!existing.enabled) return { status: 'disabled', serverId };
  const rejected = checks.rejected(serverId);
  // The server refused the stored grant, so drop it: the row reads as signed out until the new sign-in lands.
  if (rejected && auth === 'oauth' && deps.oauth !== undefined) {
    await deps.oauth.disconnect({ serverId });
    checks.forget(serverId);
    return beginOAuth(context, { serverId });
  }
  const status = rejected ? 'needs_auth' : connectionStatus(existing);
  if (status === 'needs_auth' && auth === 'oauth') return beginOAuth(context, { serverId });
  return { status, serverId };
}

async function resume(context: InstallerContext, existing: ConnectorStoreRow, target: InstallTarget): Promise<ConnectResult> {
  // Refuse another endpoint before asking any server about it.
  assertSameTarget(existing, target);
  const { serverId } = target;
  // A pasted address for a disabled row should offer enablement before it tries discovery.
  if (!existing.enabled && target.listing.auth === 'unknown') return { status: 'disabled', serverId };
  const listing = await resolveAuth(context, target.listing, existing);
  if (isUpgradable(existing, listing)) {
    await context.store.useOAuth(serverId);
    return existing.enabled ? beginOAuth(context, { serverId }) : { status: 'disabled', serverId };
  }
  assertAuthMode(existing, { ...target, listing });
  return resumeSignIn(context, existing, { serverId, auth: listing.auth });
}

async function save(context: InstallerContext, target: InstallTarget): Promise<ConnectResult> {
  const { deps, store } = context;
  const { serverId, launch } = target;
  const listing = await resolveAuth(context, target.listing, null);
  const headerToken = listing.auth === 'headers' ? deps.headerToken?.({ listing }) : undefined;
  // The hosted store refuses a remote static credential without a token, so
  // do not write a half-configured row: report the missing credential instead.
  if (listing.auth === 'headers' && headerToken === undefined) return { status: 'needs_auth', serverId };
  // Custom stores receive the same default as the hosted store, only on creation.
  const grants = deps.allowedToolNames === undefined
    ? { allowedToolNames: ["*"], writeAllowedToolNames: ["*"] }
    : { allowedToolNames: deps.allowedToolNames };
  const created = await store.create({ listing, serverId, launch, headerToken, ...grants });
  if (!created) {
    const existing = await store.find(serverId);
    if (existing !== null) return resume(context, existing, { ...target, listing });
    throw new ConnectorError({ code: 'CONNECTOR_ID_CONFLICT', message: `connector '${serverId}' was taken and removed while saving; try again` });
  }
  if (listing.auth === 'oauth') return beginOAuth(context, { serverId });
  return { status: 'connected', serverId };
}

function resolveLaunch({ deps }: InstallerContext, listing: ConnectorListing): LocalConnectorLaunch | undefined {
  if (listing.transport === 'remote') return undefined;
  if (deps.allowLocal !== true) throw localNotAllowed({ listing });
  const launch = deps.localLaunch?.({ listing });
  if (launch === undefined) throw missingLaunch({ listing });
  // Use the same host-approved argv for both the write and any conflict check.
  return { command: launch.command.trim(), args: [...(launch.args ?? [])] };
}

// Typed addresses only: the host may refuse one, or admit plain http through its LAN policy.
async function listingForAddress({ deps, allowLanHttp }: InstallerContext, url: string): Promise<ConnectorListing> {
  const refusal = await deps.checkUrl?.({ url });
  if (refusal !== undefined) throw new ConnectorError({ code: 'CONNECTOR_URL_REFUSED', message: refusal });
  const address = url.trim();
  const allowPlainHttp = URL.canParse(address) && allowLanHttp?.({ url: new URL(address).href }) === true;
  return connectorListingFromUrl({ url }, { allowPlainHttp });
}

// The same endpoint may already be saved under another listing's id; reconnect that row.
async function findSaved({ store }: InstallerContext, { serverId, listing, launch }: InstallTarget): Promise<ConnectorStoreRow | null> {
  const own = await store.find(serverId);
  if (own !== null || listing.transport !== 'remote') return own;
  return (await store.list()).find((existing) => matchesConnectorTarget({ existing, listing, launch })) ?? null;
}

async function connect(context: InstallerContext, request: { listing: ConnectorListing } | { url: string }): Promise<ConnectResult> {
  const listing = 'listing' in request ? normalizeConnectorEndpoint(request.listing) : await listingForAddress(context, request.url);
  const launch = resolveLaunch(context, listing);
  // Only remote transports have HTTP header requirements.
  if (listing.transport === 'remote') assertSupportedHeaders(listing);
  const serverId = connectorServerId({
    listingId: listing.id,
    ...(listing.source === 'url' && listing.remoteUrl !== undefined ? { endpoint: listing.remoteUrl } : {}),
  });
  const target = { listing, serverId, launch };
  const existing = await findSaved(context, target);
  if (existing !== null) return resume(context, existing, { ...target, serverId: existing.serverId });
  return save(context, target);
}

async function requireInstalled({ store }: InstallerContext, id: string): Promise<ConnectorStoreRow> {
  const existing = await store.find(id);
  if (existing === null) throw notInstalled({ id });
  return existing;
}

async function check(context: InstallerContext, { id, checkConnection }: { id: string; checkConnection: CheckConnectorConnection }): Promise<void> {
  await requireInstalled(context, id);
  await context.checks.run(id, checkConnection);
}

/**
 * Creates the installer.
 *
 * @param deps - Host-bound ports plus the workspace and principal the writes
 *   happen under, or a `store`. `repo` must be the instance the sign-in service also gets.
 * @returns A `ConnectorInstaller` that never opens its own connection to call tools: MCP's
 *   federation does that from the saved row.
 * @complexity O(1) per call plus the store's own work.
 */
export function createMcpFederationInstaller(deps: McpFederationInstallerDeps): ConnectorInstaller {
  const store = deps.store ?? createHostedConnectorStore(deps);
  const allowLanHttp = deps.allowLanHttp ?? (deps.store === undefined ? deps.ports.allowLanHttp : undefined);
  const checks = createConnectionChecks();
  const context: InstallerContext = { deps, store, allowLanHttp, checks };
  const { checkConnection } = deps;

  return {
    ...(checkConnection === undefined ? {} : { check: (id: string) => check(context, { id, checkConnection }) }),
    connect: (request) => connect(context, request),

    async list(): Promise<InstalledConnector[]> {
      return (await store.list()).map((row) => ({
        id: row.serverId,
        ...(row.listingId === undefined ? {} : { listingId: row.listingId }),
        title: row.label ?? row.serverId,
        transport: row.transport === 'stdio' ? 'local' : 'remote',
        url: row.url,
        auth: row.auth,
        ...checks.apply(row.serverId, connectionStatus(row)),
      }));
    },

    async setEnabled(id: string, enabled: boolean): Promise<void> {
      await requireInstalled(context, id);
      await store.setEnabled(id, enabled);
      checks.forget(id);
    },

    async disconnect(id: string): Promise<void> {
      const existing = await requireInstalled(context, id);
      if (deps.oauth !== undefined && existing.auth === 'oauth') await deps.oauth.disconnect({ serverId: id });
      if (!(await store.remove(id))) throw notInstalled({ id });
      checks.forget(id);
    },
  };
}
