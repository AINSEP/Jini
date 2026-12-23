/**
 * @file Handlers for the two connector tools.
 *
 * They depend only on the `./ports` interfaces: the catalog capability and the
 * installer arrive as dependencies, so neither handler imports the registry
 * client, MCP or React. That is also what makes them testable with plain fakes.
 */

import {
  createApprovalHandler,
  optionalBoolean,
  optionalString,
  requireInputRecord,
  requireString,
  ToolInputError,
  type ApprovalSteps,
  type ToolExecutionContext,
  type ToolExecutionOptions,
  type ToolHandler,
} from '@jini-ai/core';
import { ConnectorError } from '../core/errors.js';
import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { displayConnectorEndpoint } from '../core/url.js';
import { describeConnectorTarget, findConnectorListing, type ConnectorApprovalPreview } from './approval.js';
import type { ConnectResult, ConnectorCatalogPort, ConnectorInstaller, ConnectorListing } from '../ports/index.js';

/** What the handlers read: the catalog capability and the installation port. */
export interface ConnectorToolDeps {
  readonly catalog: ConnectorCatalogPort;
  readonly installer: ConnectorInstaller;
  /** Host-owned human confirmation transport for the prepared connector. */
  readonly askHuman?: ApprovalSteps<unknown, ConnectorApprovalPreview>['askHuman'];
  /** The installer's plain-http rule, so the tool accepts the same typed addresses as the page. */
  readonly allowPlainHttp?: (input: { url: string }) => boolean;
  /** Deliver a private sign-in link directly to the human through the host UI. */
  readonly deliverAuthUrl?: (required: { ctx: ToolExecutionContext; serverId: string; authUrl: string }, options: ToolExecutionOptions) => Promise<void>;
}

/** The model-safe projection of a listing: header NAMES only, no values, no credentials. */
export interface ConnectorToolView {
  readonly id: string;
  readonly title: string;
  readonly publisher: string;
  readonly description: string;
  readonly version: string;
  readonly transport: 'remote' | 'local';
  readonly url: string | null;
  readonly auth: 'oauth' | 'headers' | 'none' | 'unknown';
  readonly requiredHeaders: readonly string[];
  readonly verifiedPublisher: boolean;
  readonly source: ConnectorListing['source'];
}

/**
 * @complexity O(headers) in the listing size.
 */
export function toConnectorToolView({ listing }: { listing: ConnectorListing }): ConnectorToolView {
  return {
    id: listing.id,
    title: listing.title,
    publisher: listing.publisher,
    description: listing.description,
    version: listing.version,
    transport: listing.transport,
    url: displayConnectorEndpoint({ url: listing.remoteUrl }) ?? null,
    auth: listing.auth,
    requiredHeaders: listing.requiredHeaders,
    verifiedPublisher: listing.verifiedPublisher,
    source: listing.source,
  };
}

/**
 * `find_connector` — read-only catalog search.
 *
 * @complexity O(page size) in the catalog call.
 */
export function findConnectorHandler({ catalog }: ConnectorToolDeps, _optional = {}): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    const query = requireString({ input, key: 'query' });
    const includeCommunity = optionalBoolean({ input, key: 'includeCommunity' }) ?? false;
    const result = await catalog.list({ query, includeCommunity });
    return {
      connectors: result.listings.map((listing) => toConnectorToolView({ listing })),
      ...(result.stale ? { stale: true } : {}),
    };
  };
}

function publicAuthUrl(authUrl: string): boolean {
  if (!URL.canParse(authUrl)) return false;
  const parsed = new URL(authUrl);
  return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
}

function checkInstallCancellation(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ConnectorError({
      code: 'CONNECTOR_INSTALL_CANCELLED',
      message: 'Connector installation was cancelled before dispatch',
      cause: signal.reason,
    });
  }
}

async function connectResult({ result, ctx, options, deliverAuthUrl }: {
  result: ConnectResult;
  ctx: ToolExecutionContext;
  options: ToolExecutionOptions;
  deliverAuthUrl: ConnectorToolDeps['deliverAuthUrl'];
}): Promise<Record<string, unknown>> {
  const response = { status: result.status, serverId: result.serverId };
  if (result.status !== 'needs_auth' || result.authUrl === undefined) return response;
  const { authUrl, serverId } = result;
  if (publicAuthUrl(authUrl)) return { ...response, authUrl };
  // Parameterized sign-in links still reach the human through the host's private delivery port.
  await deliverAuthUrl?.({ ctx, serverId, authUrl }, options);
  return response;
}

type ApprovedConnectorTarget =
  | { readonly listing: ConnectorListing; readonly catalogId: string }
  | { readonly listing: ConnectorListing; readonly url: string };

async function prepareTarget(
  { catalog, allowPlainHttp }: Pick<ConnectorToolDeps, 'catalog' | 'allowPlainHttp'>,
  input: unknown,
): Promise<ApprovedConnectorTarget> {
  const record = requireInputRecord({ input });
  const id = optionalString({ input: record, key: 'id' });
  const url = optionalString({ input: record, key: 'url' });
  // Keep the same normalized URL for both the preview and the eventual request.
  if (id === undefined && url !== undefined) {
    const listing = connectorListingFromUrl({ url }, { allowPlainHttp: allowPlainHttp?.({ url: url.trim() }) === true });
    return { listing, url: listing.remoteUrl ?? url };
  }
  if (id === undefined || url !== undefined) {
    throw new ToolInputError({ message: "connect_connector takes exactly one of 'id' or 'url'." });
  }
  const listing = await findConnectorListing({ catalog, id });
  if (listing === undefined) {
    throw new ConnectorError({ code: 'CONNECTOR_NOT_FOUND', message: `connector '${id}' was not found in the catalog` });
  }
  return { catalogId: id, listing: Object.freeze({ ...listing, requiredHeaders: Object.freeze([...listing.requiredHeaders]) }) };
}

function targetIdentity(listing: ConnectorListing): string {
  return JSON.stringify([
    listing.id, listing.name, listing.title, listing.publisher, listing.verifiedPublisher,
    listing.transport, listing.remoteUrl, listing.auth, listing.requiredHeaders, listing.source, listing.version,
  ]);
}

function staleApproval(): ConnectorError {
  return new ConnectorError({
    code: 'CONNECTOR_APPROVAL_STALE',
    message: 'the connector target changed during approval; review the current listing before connecting',
  });
}

async function revalidateTarget(catalog: ConnectorCatalogPort, id: string, approved: ConnectorListing): Promise<void> {
  let current: ConnectorListing | undefined;
  try {
    current = await findConnectorListing({ catalog, id });
  } catch (error) {
    // A listing that no longer meets endpoint policy can no longer be approved.
    if (error instanceof ConnectorError && error.code === 'CONNECTOR_INVALID_URL') throw staleApproval();
    throw error;
  }
  if (current === undefined || targetIdentity(current) !== targetIdentity(approved)) throw staleApproval();
}

const APPROVAL_REFUSAL_CODES = {
  declined: 'CONNECTOR_APPROVAL_DECLINED',
  expired: 'CONNECTOR_APPROVAL_EXPIRED',
  abandoned: 'CONNECTOR_APPROVAL_ABANDONED',
} as const;

/**
 * `connect_connector` — one install, by listing id or URL.
 *
 * @throws {ToolInputError} When both or neither of `id`/`url` is given.
 * @throws {ConnectorError} `CONNECTOR_NOT_FOUND` when the id is not in the catalog.
 * @complexity O(catalog lookup) plus the installer's own work.
 */
export function connectConnectorHandler(
  { catalog, installer, askHuman, deliverAuthUrl, allowPlainHttp }: ConnectorToolDeps,
  _optional = {},
): ToolHandler {
  return createApprovalHandler<ApprovedConnectorTarget, ConnectorApprovalPreview>({
    async prepare({ ctx }) {
      try {
        return await prepareTarget({ catalog, ...(allowPlainHttp === undefined ? {} : { allowPlainHttp }) }, ctx.input);
      } finally {
        // The catalog read can outlive the caller's cancellation.
        checkInstallCancellation(ctx.signal);
      }
    },
    describe: ({ prepared }) => ({
      ask: askHuman !== undefined,
      description: describeConnectorTarget(prepared.listing),
    }),
    askHuman: askHuman ?? (() => {
      throw new ConnectorError({
        code: 'CONNECTOR_APPROVAL_UNAVAILABLE',
        message: 'the host has no connector confirmation transport',
      });
    }),
    async run({ ctx, prepared }, options) {
      const request = 'url' in prepared ? { url: prepared.url } : { listing: prepared.listing };
      // Pasted endpoints are already fixed by the prepared input. Only catalog IDs are mutable.
      if ('catalogId' in prepared) await revalidateTarget(catalog, prepared.catalogId, prepared.listing);
      checkInstallCancellation(ctx.signal);
      return connectResult({ result: await installer.connect(request), ctx, options, deliverAuthUrl });
    },
    notConfirmed({ reason }) {
      throw new ConnectorError({
        code: APPROVAL_REFUSAL_CODES[reason],
        message: `connector confirmation was ${reason}`,
      });
    },
  });
}

/**
 * `list_connectors` — the stored connections with the same status and reason the page shows.
 *
 * @complexity O(installed).
 */
export function listConnectorsHandler({ installer }: ConnectorToolDeps, _optional = {}): ToolHandler {
  return async () => ({
    connectors: (await installer.list()).map((row) => ({
      id: row.id,
      title: row.title,
      transport: row.transport,
      url: displayConnectorEndpoint({ url: row.url ?? undefined }) ?? null,
      auth: row.auth,
      status: row.status,
      ...(row.reason === undefined ? {} : { reason: row.reason }),
      ...(row.code === undefined ? {} : { code: row.code }),
    })),
  });
}

/**
 * @returns Handlers keyed by tool id, matching `./agent-tools.ts`.
 * @complexity O(1).
 */
export function createConnectorToolHandlers(deps: ConnectorToolDeps): Record<string, ToolHandler> {
  return {
    find_connector: findConnectorHandler(deps),
    connect_connector: connectConnectorHandler(deps),
    list_connectors: listConnectorsHandler(deps),
  };
}
