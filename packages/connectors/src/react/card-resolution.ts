/** @file Which state each card shows, from the installer's stored rows and in-flight results. */

import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { connectorServerId } from '../core/server-id.js';
import type { ConnectResult, ConnectorListing, InstalledConnector } from '../ports/index.js';
import type { ConnectorCardState } from './ConnectorCard.js';
import type { UseConnectorInstallerResult } from './hooks.js';

export interface CardResolution {
  readonly state: ConnectorCardState;
  readonly installedId?: string;
  readonly authUrl?: string;
  readonly reason?: string;
  readonly code?: string;
}

function hasListingIdentity(row: InstalledConnector, listing: ConnectorListing, expectedId: string, serverId: string | undefined): boolean {
  // Host-provided ownership takes precedence over a derived or legacy server ID.
  if (row.listingId !== undefined) return row.listingId === listing.id;
  return row.id === serverId || row.id === expectedId || row.id === listing.id;
}

export function findInstalled(listing: ConnectorListing, rows: readonly InstalledConnector[], serverId: string | undefined): InstalledConnector | undefined {
  const expectedId = connectorServerId({
    listingId: listing.id,
    ...(listing.source === 'url' && listing.remoteUrl !== undefined ? { endpoint: listing.remoteUrl } : {}),
  });
  const byIdentity = rows.find((row) => hasListingIdentity(row, listing, expectedId, serverId) && matchesListingTransport(row, listing));
  // A reload forgets which listing saved a row; the same remote endpoint is still the same server.
  return byIdentity ?? (listing.transport === 'remote' ? rows.find((row) => matchesListingTransport(row, listing)) : undefined);
}

// The installer's normalization, so spelling differences never split one endpoint in two.
function endpointHref(url: string): string {
  return URL.canParse(url) ? new URL(url).href : url;
}

function matchesListingTransport(row: InstalledConnector, listing: ConnectorListing): boolean {
  if (row.transport !== listing.transport) return false;
  if (listing.transport === 'local') return true;
  // A stored connection can keep the same ID when the catalog endpoint changes.
  const endpoint = listing.remoteUrl;
  if (endpoint === undefined || row.url === null) return false;
  return endpointHref(row.url) === endpointHref(endpoint);
}

// A sign-in URL belongs only to the request that created or resumed the matching connection.
export function connectorAuthCard(match: InstalledConnector | undefined, result: ConnectResult | undefined): CardResolution {
  const authUrl = result?.status === 'needs_auth' && (match === undefined || match.id === result.serverId)
    ? result.authUrl
    : undefined;
  return {
    state: 'needs_auth',
    ...(match === undefined ? {} : { installedId: match.id }),
    ...(authUrl === undefined ? {} : { authUrl }),
  };
}

function storedConnectorCard(row: InstalledConnector, result: ConnectResult | undefined): CardResolution {
  if (row.status === 'needs_auth') return connectorAuthCard(row, result);
  return {
    state: row.status, installedId: row.id,
    ...(row.reason === undefined ? {} : { reason: row.reason }),
    ...(row.code === undefined ? {} : { code: row.code }),
  };
}

// Prefer the persisted connection, while keeping a successful new connection visible before refresh.
export function settledConnectorCard(match: InstalledConnector | undefined, result: ConnectResult | undefined): CardResolution {
  // Persisted availability takes precedence over a transient connection result.
  if (match !== undefined) return storedConnectorCard(match, result);
  if (result === undefined) return { state: 'idle' };
  if (result.status === 'disabled') return { state: 'disabled', installedId: result.serverId };
  if (result.status === 'connected') return { state: 'connected' };
  return connectorAuthCard(undefined, result);
}

function resultForListing(id: string, installer: UseConnectorInstallerResult): ConnectResult | undefined {
  const latest = installer.lastConnect;
  return installer.connectResults?.get(id) ?? (latest?.targetId === id ? latest.result : undefined);
}

// Disconnect is keyed by the installed connection, while connect is keyed by the listing.
function isPending(installer: UseConnectorInstallerResult, listingId: string, rowId: string | undefined): boolean {
  const pending = installer.pendingIds ?? new Set([installer.pendingId]);
  return pending.has(listingId) || (rowId !== undefined && pending.has(rowId));
}

/** Resolves each card using only its own in-flight result or persisted connection identity. */
export function resolveCard(listing: ConnectorListing, installer: UseConnectorInstallerResult): CardResolution {
  const result = resultForListing(listing.id, installer);
  const serverId = result?.serverId ?? installer.connectionIds?.get(listing.id);
  const match = findInstalled(listing, installer.installed, serverId);
  if (isPending(installer, listing.id, match?.id)) return { state: 'connecting' };
  if (match !== undefined && installer.checkingIds?.has(match.id)) return { state: 'checking', installedId: match.id };
  return settledConnectorCard(match, result);
}

// An installer resumes the connection stored at an address, so a signed-out row can be signed in from
// what it holds. Only where the address picks out this row alone, spelled as the installer compares
// it: otherwise connecting could add a second connection or resume a different one.
function resumesByAddress(row: InstalledConnector, rows: readonly InstalledConnector[], url: string): boolean {
  if (row.transport !== 'remote' || row.auth !== 'oauth' || row.status !== 'needs_auth') return false;
  if (url !== endpointHref(url)) return false;
  return !rows.some((other) => other.id !== row.id && other.url !== null && endpointHref(other.url) === url);
}

/** A stored address a listing can be rebuilt from: a well-formed https one. */
function httpsAddress(url: string | null): string | undefined {
  return url !== null && URL.canParse(url) && url.startsWith('https:') ? url : undefined;
}

/**
 * The listing a stored row stands for when no catalog describes it. A URL that derives the row's own
 * id rebuilds the listing it was pasted as.
 */
function listingFromRow(row: InstalledConnector, rows: readonly InstalledConnector[]): { listing: ConnectorListing; resumable: boolean } {
  const url = httpsAddress(row.url);
  if (url !== undefined) {
    const listing = connectorListingFromUrl({ url });
    if (connectorServerId({ listingId: listing.id, endpoint: listing.remoteUrl ?? url }) === row.id) {
      return { listing: { ...listing, title: row.title, description: '' }, resumable: true };
    }
  }
  const listing: ConnectorListing = {
    id: row.listingId ?? row.id, name: row.id, publisher: url === undefined ? row.id : new URL(url).host, title: row.title,
    description: '', version: '', transport: row.transport, auth: row.auth, requiredHeaders: [],
    verifiedPublisher: false, source: 'url', ...(url === undefined ? {} : { remoteUrl: url }),
  };
  return { listing, resumable: url !== undefined && resumesByAddress(row, rows, url) };
}

export interface InstalledCard extends CardResolution {
  readonly listing: ConnectorListing;
  /** True when a catalog or curated listing describes this connection. */
  readonly known: boolean;
  /** True when connecting `listing` again resumes this same stored connection. */
  readonly resumable: boolean;
}

/** Whether `listing` is the one that describes this stored connection. */
export function describesRow(listing: ConnectorListing, row: InstalledConnector, installer: UseConnectorInstallerResult): boolean {
  return findInstalled(listing, [row], installer.connectionIds?.get(listing.id)) !== undefined;
}

/** Resolves the card for one stored connection, described by a known listing where there is one. */
export function resolveInstalled(
  row: InstalledConnector,
  listings: readonly ConnectorListing[],
  installer: UseConnectorInstallerResult,
): InstalledCard {
  const match = listings.find((listing) => describesRow(listing, row, installer));
  const described = match === undefined
    ? { ...listingFromRow(row, installer.installed), known: false }
    : { listing: match, known: true, resumable: true };
  const results = [installer.urlConnect?.result, ...(installer.connectResults?.values() ?? [])];
  const settled = settledConnectorCard(row, results.find((result) => result?.serverId === row.id));
  const busy = isPending(installer, described.listing.id, row.id);
  const checking = installer.checkingIds?.has(row.id) ? { state: 'checking' as const } : {};
  return { ...described, ...settled, ...checking, ...(busy ? { state: 'connecting' as const } : {}) };
}
