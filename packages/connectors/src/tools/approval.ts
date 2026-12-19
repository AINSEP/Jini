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
import type { ConnectorCatalogPort } from '../ports/index.js';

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
 *   catalog, `CONNECTOR_INVALID_URL` when a URL is not https.
 * @complexity O(catalog lookup).
 */
export async function previewConnectorConnect({
  catalog,
  input,
}: {
  catalog: ConnectorCatalogPort;
  input: unknown;
}): Promise<ConnectorApprovalPreview> {
  const record = requireInputRecord({ input });
  const id = optionalString({ input: record, key: 'id' });
  const url = optionalString({ input: record, key: 'url' });
  const listing = id !== undefined
    ? await catalog.find({ id })
    : url !== undefined
      ? connectorListingFromUrl({ url })
      : undefined;
  if (listing === undefined) {
    throw new ConnectorError({
      code: 'CONNECTOR_NOT_FOUND',
      message: `connector '${id ?? url ?? 'unknown'}' was not found in the catalog`,
    });
  }
  return {
    summary: `Connect ${listing.title} by ${listing.publisher}.`,
    facts: [
      { label: 'Publisher', value: listing.publisher },
      { label: 'Trust', value: listing.verifiedPublisher ? 'Verified' : 'Community' },
      { label: 'URL', value: listing.remoteUrl ?? url ?? '' },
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
  const target = typeof record.id === 'string'
    ? record.id
    : typeof record.url === 'string'
      ? record.url
      : 'the selected connector';
  return {
    summary: `Connect ${target}.`,
    facts: [{ label: 'Target', value: target }],
  };
};
