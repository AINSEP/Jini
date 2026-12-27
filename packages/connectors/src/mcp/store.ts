/**
 * @file Where the installer keeps connections: a port, and the default over the
 * `@jini-ai/mcp` hosted federation store.
 *
 * A host that owns its connection records implements `ConnectorStore`; its sign-in
 * service must then read and write the same records.
 */

import { RecordVersionConflictError } from '@jini-ai/core/optimistic-concurrency';
import type { Clock, UUID } from '@jini-ai/core/primitives';
import type { KeyringPort, SecretSealerPort } from '@jini-ai/core/contracts/vault';
import type { ExternalMcpServerRecord, ExternalMcpServerRepoPort, SaveExternalMcpServerInput } from '@jini-ai/core/contracts/hosted-mcp';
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
import { ConnectorError } from '../core/errors.js';
import type { ConnectorListing, InstalledConnector } from '../ports/index.js';

export type LocalConnectorLaunch = { command: string; args?: readonly string[] };
export type ConnectorAuthMode = InstalledConnector['auth'];

/** One saved connection, as the installer needs to see it. */
export interface ConnectorStoreRow {
  readonly serverId: string;
  /** The catalog name the connection was added from, where the store keeps one. */
  readonly listingId?: string;
  readonly label: string | null;
  readonly transport: ExternalMcpServerRecord['transport'];
  readonly url: ExternalMcpServerRecord['url'];
  readonly command: ExternalMcpServerRecord['command'];
  /** The local arguments as a JSON array. */
  readonly args: ExternalMcpServerRecord['args'];
  readonly enabled: boolean;
  readonly auth: ConnectorAuthMode;
  /** Whether the connection is usable as stored: signed in, or holding its token, or needing neither. */
  readonly authorized: boolean;
  /** Whether any credential is stored, usable or not. */
  readonly hasCredentials: boolean;
}

export interface ConnectorStoreCreate {
  readonly serverId: string;
  readonly listing: ConnectorListing & { readonly auth: ConnectorAuthMode };
  readonly launch: LocalConnectorLaunch | undefined;
  readonly headerToken: string | undefined;
  readonly allowedToolNames: readonly string[];
  readonly writeAllowedToolNames?: readonly string[];
}

export interface ConnectorStore {
  find(serverId: string): Promise<ConnectorStoreRow | null>;
  list(): Promise<ConnectorStoreRow[]>;
  /** Saves a new connection; `false` when another write took the id first. */
  create(input: ConnectorStoreCreate): Promise<boolean>;
  /** Switches a saved credential-free connection to OAuth, keeping its label, state and tool grants. */
  useOAuth(serverId: string): Promise<void>;
  setEnabled(serverId: string, enabled: boolean): Promise<void>;
  remove(serverId: string): Promise<boolean>;
}

export interface HostedConnectorStoreDeps {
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
  /**
   * Set when `repo` stores `catalogListingId` (for `SqlExternalMcpServerRepo`, a nullable text column
   * `catalog_listing_id`). Left off, the name is never written, so a table without the column works.
   */
  readonly keepsListingId?: boolean;
}

const STORE_AUTH_MODE = { oauth: 'oauth', headers: 'static_env', none: 'none' } as const;
const CONNECTOR_AUTH_MODE = { oauth: 'oauth', static_env: 'headers', none: 'none' } as const;

// Translate the listing's authentication choice into the hosted store's credential fields.
export function connectorStoreAuthFields(auth: ConnectorAuthMode, headerToken: string | undefined) {
  const authMode = STORE_AUTH_MODE[auth];
  return {
    authMode,
    ...(headerToken === undefined ? {} : { accessToken: headerToken }),
    ...(auth === 'oauth' ? { oauth: {} } : {}),
  };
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

// Only a catalog's own names are kept: a pasted or folder connection is private to its owner, and a
// kept name is later looked up in the catalog.
function catalogNameFields(listing: ConnectorListing, keep: boolean | undefined): { catalogListingId?: string } {
  const fromCatalog = listing.source === 'registry' || listing.source === 'curated';
  return keep === true && fromCatalog ? { catalogListingId: listing.id } : {};
}

// Shape the shared store input without coupling it to transport launch or authentication callbacks.
export function connectorStoreInput({ listing, serverId, launch, headerToken, deps }: {
  listing: ConnectorStoreCreate['listing'];
  serverId: string;
  launch: LocalConnectorLaunch | undefined;
  headerToken: string | undefined;
  deps: Pick<HostedConnectorStoreDeps, 'workspaceId' | 'principalId' | 'keepsListingId'> & {
    readonly allowedToolNames?: readonly string[];
    readonly writeAllowedToolNames?: readonly string[];
  };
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
    // A provided list (including an empty selection) keeps its scoped write behavior.
    allowedToolNames: (deps.allowedToolNames ?? ["*"]).join(','),
    writeAllowedToolNames: (deps.writeAllowedToolNames ?? (deps.allowedToolNames === undefined ? ["*"] : [])).join(','),
    principalId: deps.principalId,
    ...catalogNameFields(listing, deps.keepsListingId),
    ...credentials,
  };
}

function isAuthorized(record: ExternalMcpServerRecord): boolean {
  const mode = resolveExternalMcpAuthMode(record);
  if (mode === 'oauth') return resolveExternalMcpOAuthStatus(record) === 'connected';
  // A header-authenticated row saved before the host could supply a token is
  // stored but not usable; do not report it as connected.
  if (mode === 'static_env') return externalMcpRecordHasStaticAccessToken(record);
  return true;
}

function toRow(record: ExternalMcpServerRecord): ConnectorStoreRow {
  return {
    serverId: record.serverId,
    ...(record.catalogListingId ? { listingId: record.catalogListingId } : {}),
    label: record.label,
    transport: record.transport,
    url: record.url,
    command: record.command,
    args: record.args,
    enabled: record.enabled,
    auth: CONNECTOR_AUTH_MODE[resolveExternalMcpAuthMode(record)],
    authorized: isAuthorized(record),
    hasCredentials: Boolean(record.sealedOAuth) || externalMcpRecordHasStaticAccessToken(record),
  };
}

/** The default store: the same validated row the admin form writes. */
export function createHostedConnectorStore(deps: HostedConnectorStoreDeps): ConnectorStore {
  function storeDeps(): Parameters<typeof saveExternalMcpServer>[0] {
    return { repo: deps.repo, sealer: deps.sealer, keyring: deps.keyring, clock: deps.clock, ...deps.ports };
  }

  function findRecord(serverId: string): Promise<ExternalMcpServerRecord | null> {
    return deps.repo.findByServerId({ workspaceId: deps.workspaceId, serverId });
  }

  async function requireRecord(serverId: string): Promise<ExternalMcpServerRecord> {
    const record = await findRecord(serverId);
    if (record === null) throw new ConnectorError({ code: 'CONNECTOR_NOT_FOUND', message: `connector '${serverId}' is not installed` });
    return record;
  }

  return {
    async find(serverId) {
      const record = await findRecord(serverId);
      return record === null ? null : toRow(record);
    },
    async list() {
      return (await deps.repo.listByWorkspaceId(deps.workspaceId)).map(toRow);
    },
    async create({ serverId, listing, launch, headerToken, allowedToolNames, writeAllowedToolNames }) {
      const input = connectorStoreInput({
        listing, serverId, launch, headerToken,
        deps: {
          workspaceId: deps.workspaceId, principalId: deps.principalId, allowedToolNames,
          ...(writeAllowedToolNames === undefined ? {} : { writeAllowedToolNames }),
          ...(deps.keepsListingId === undefined ? {} : { keepsListingId: deps.keepsListingId }),
        },
      });
      try {
        await saveExternalMcpServer(storeDeps(), input);
      } catch (error) {
        // Only a create conflict can be reconciled against the record that won the write,
        // and a concurrent deletion can leave no record to resume.
        if (!(error instanceof RecordVersionConflictError) || (await findRecord(serverId)) === null) throw error;
        return false;
      }
      return true;
    },
    async useOAuth(serverId) {
      const record = await requireRecord(serverId);
      const grants = readExternalMcpToolGrants(record);
      await saveExternalMcpServer(storeDeps(), {
        workspaceId: deps.workspaceId,
        serverId,
        label: record.label ?? '',
        transport: record.transport,
        authMode: 'oauth',
        oauth: {},
        enabled: record.enabled,
        expectedVersion: record.version,
        command: '',
        url: record.url ?? '',
        args: '',
        allowedToolNames: grants.allowedToolNames.join(','),
        writeAllowedToolNames: grants.writeAllowedToolNames.join(','),
        principalId: deps.principalId,
      });
    },
    // Only the access columns are written, so credentials and tool grants survive the switch.
    async setEnabled(serverId, enabled) {
      const record = await requireRecord(serverId);
      await applyExternalMcpAccess({
        repo: deps.repo,
        clock: deps.clock,
        workspaceId: deps.workspaceId,
        serverId,
        expected: externalMcpAccessSnapshot({ record }),
        access: { enabled, ...readExternalMcpToolGrants(record) },
        principalId: deps.principalId,
      });
    },
    remove(serverId) {
      return deleteExternalMcpServer({ repo: deps.repo }, { workspaceId: deps.workspaceId, serverId });
    },
  };
}
