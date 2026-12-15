/**
 * @file Turns a listing id into a federation connection id.
 *
 * `@jini-ai/mcp`'s hosted store derives every federated tool id from its
 * `serverId` (`mcp__<connection>__<tool>`), so an id may hold only lowercase
 * letters, digits and hyphens, must start with a letter or digit, and is capped
 * at 40 characters. Registry names (`acme/docs`, `io.github.owner/server`) and
 * URLs are not valid ids as written, so they are slugged here, once, instead of
 * at each call site.
 */

const MAX_CONNECTION_ID_LENGTH = 40;
const FALLBACK_CONNECTION_ID = 'connector';

/**
 * Slug a listing id into a valid federation connection id.
 *
 * @param listingId - The listing's `id` (a registry name or a URL-derived name).
 * @returns Lowercase `[a-z0-9-]`, starting with a letter or digit, at most 40
 *   characters; `connector` when nothing usable remains.
 * @complexity O(n) in the id length.
 */
export function connectorServerId({ listingId }: { readonly listingId: string }): string {
  const slug = listingId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_CONNECTION_ID_LENGTH)
    .replace(/-+$/, '');
  return slug.length === 0 ? FALLBACK_CONNECTION_ID : slug;
}
