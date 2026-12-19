/**
 * @file Handlers for the two connector tools.
 *
 * They depend only on the `./ports` interfaces: the catalog capability and the
 * installer arrive as dependencies, so neither handler imports the registry
 * client, MCP or React. That is also what makes them testable with plain fakes.
 */

import {
  optionalBoolean,
  optionalString,
  requireInputRecord,
  requireString,
  ToolInputError,
  type ToolHandler,
} from '@jini-ai/core';
import { ConnectorError } from '../core/errors.js';
import type { ConnectResult, ConnectorCatalogPort, ConnectorInstaller, ConnectorListing } from '../ports/index.js';

/** What the handlers read: the catalog capability and the installation port. */
export interface ConnectorToolDeps {
  readonly catalog: ConnectorCatalogPort;
  readonly installer: ConnectorInstaller;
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
  readonly auth: 'oauth' | 'headers' | 'none';
  readonly requiredHeaders: readonly string[];
  readonly verifiedPublisher: boolean;
  readonly source: 'registry' | 'curated' | 'url';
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
    url: listing.remoteUrl ?? null,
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

function connectResult({ result }: { result: ConnectResult }): Record<string, unknown> {
  if (result.status === 'needs_auth' && result.authUrl !== undefined) {
    return { status: result.status, serverId: result.serverId, authUrl: result.authUrl };
  }
  return { status: result.status, serverId: result.serverId };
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

async function install(
  { catalog, installer, id, url }: ConnectorToolDeps & { id: string | undefined; url: string | undefined },
  signal: AbortSignal,
): Promise<ConnectResult> {
  checkInstallCancellation(signal);
  if (id !== undefined) {
    let listing: ConnectorListing | undefined;
    try {
      listing = await catalog.find({ id });
    } finally {
      // The catalog read can outlive the caller's cancellation.
      checkInstallCancellation(signal);
    }
    if (listing === undefined) {
      throw new ConnectorError({
        code: 'CONNECTOR_NOT_FOUND',
        message: `connector '${id}' was not found in the catalog`,
      });
    }
    return installer.connect({ listing });
  }
  if (url !== undefined) return installer.connect({ url });
  throw new ToolInputError({ message: "connect_connector takes exactly one of 'id' or 'url'." });
}

/**
 * `connect_connector` — one install, by listing id or URL.
 *
 * @throws {ToolInputError} When both or neither of `id`/`url` is given.
 * @throws {ConnectorError} `CONNECTOR_NOT_FOUND` when the id is not in the catalog.
 * @complexity O(catalog lookup) plus the installer's own work.
 */
export function connectConnectorHandler({ catalog, installer }: ConnectorToolDeps, _optional = {}): ToolHandler {
  return async (ctx) => {
    const input = requireInputRecord({ input: ctx.input });
    const id = optionalString({ input, key: 'id' });
    const url = optionalString({ input, key: 'url' });
    if (id !== undefined && url !== undefined) {
      throw new ToolInputError({ message: "connect_connector takes exactly one of 'id' or 'url'." });
    }
    return connectResult({ result: await install({ catalog, installer, id, url }, ctx.signal) });
  };
}

/**
 * @returns Handlers keyed by tool id, matching `./agent-tools.ts`.
 * @complexity O(1).
 */
export function createConnectorToolHandlers(deps: ConnectorToolDeps): Record<string, ToolHandler> {
  return {
    find_connector: findConnectorHandler(deps),
    connect_connector: connectConnectorHandler(deps),
  };
}
