/**
 * @file Approval presentation for `connect_connector`.
 *
 * Two shapes, because they run at different moments. `previewConnectorConnect`
 * can resolve the listing (it is async), so it shows the publisher, the
 * Verified/Community mark and the URL the person is approving.
 * `summarizeConnectorConnect` is the synchronous `ToolApprovalFormatter` a
 * registration carries; it has only the input, so it names the target without
 * claiming a publisher it could not have checked.
 */

import {
  optionalString,
  requireInputRecord,
  type ToolApprovalFact,
  type ToolApprovalFormatter,
} from '@jini-ai/core';
import { ConnectorError } from '../core/errors.js';
import { connectorListingFromUrl } from '../core/listing-from-url.js';
import { displayConnectorEndpoint, normalizeConnectorEndpoint } from '../core/url.js';
import type { ConnectorCatalogPort, ConnectorListing } from '../ports/index.js';

export interface ConnectorApprovalPreview {
  readonly summary: string;
  readonly facts: readonly ToolApprovalFact[];
}

function inputRecord({ input }: { input: unknown }): Record<string, unknown> {
  try {
    return requireInputRecord({ input });
  } catch {
    return {};
  }
}

/**
 * Resolves the target listing and describes what connecting it would do.
 *
 * @throws {ToolInputError} When the input is not an object.
 * @throws {ConnectorError} `CONNECTOR_NOT_FOUND` when the id is not in the
 *   catalog, `CONNECTOR_INVALID_URL` when a URL is not https and the host's plain-http rule does not allow it.
 * @complexity O(catalog lookup).
 */
export async function previewConnectorConnect({
  catalog,
  input,
  allowPlainHttp,
}: {
  catalog: ConnectorCatalogPort;
  input: unknown;
  allowPlainHttp?: (input: { url: string }) => boolean;
}): Promise<ConnectorApprovalPreview> {
  const record = requireInputRecord({ input });
  const id = optionalString({ input: record, key: 'id' });
  const url = optionalString({ input: record, key: 'url' });
  const listing = id !== undefined
    ? await findConnectorListing({ catalog, id })
    : url !== undefined
      ? connectorListingFromUrl({ url }, { allowPlainHttp: allowPlainHttp?.({ url: url.trim() }) === true })
      : undefined;
  if (listing === undefined) {
    throw new ConnectorError({
      code: 'CONNECTOR_NOT_FOUND',
      message: `connector '${id ?? url ?? 'unknown'}' was not found in the catalog`,
    });
  }
  return describeConnectorTarget(listing);
}

/** Resolves and normalizes the same catalog target used by approval and installation. */
export async function findConnectorListing({ catalog, id }: { catalog: ConnectorCatalogPort; id: string }): Promise<ConnectorListing | undefined> {
  const listing = await catalog.find({ id });
  return listing === undefined ? undefined : normalizeConnectorEndpoint(listing);
}

/** Describe an already resolved target without another catalog read. */
export function describeConnectorTarget(listing: ConnectorListing): ConnectorApprovalPreview {
  return {
    summary: `Connect ${listing.title} by ${listing.publisher}.`,
    facts: [
      { label: 'Publisher', value: listing.publisher },
      { label: 'Trust', value: listing.verifiedPublisher ? 'Verified' : 'Community' },
      { label: 'URL', value: displayConnectorEndpoint({ url: listing.remoteUrl }) ?? '' },
    ],
  };
}

/**
 * The synchronous formatter a `connect_connector` registration carries.
 *
 * @complexity O(1).
 */
export const summarizeConnectorConnect: ToolApprovalFormatter = ({ input }) => {
  const record = inputRecord({ input });
  const target = (typeof record.id === 'string' ? record.id : undefined)
    ?? displayConnectorEndpoint({ url: typeof record.url === 'string' ? record.url : undefined })
    ?? 'the selected connector';
  return {
    summary: `Connect ${target}.`,
    facts: [{ label: 'Target', value: target }],
  };
};
