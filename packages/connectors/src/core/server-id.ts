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
 *   characters, including a fingerprint of the full, case-sensitive identity.
 * @complexity O(n) in the id length.
 */
export function connectorServerId({ listingId, endpoint }: { readonly listingId: string; readonly endpoint?: string }): string {
  // FNV-1a over UTF-16 code units works synchronously in both React and Node.
  // This disambiguates lossy slugs. The installer still checks the stored target.
  const identity = endpoint === undefined ? listingId : JSON.stringify([listingId, endpoint]);
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < identity.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(identity.charCodeAt(i))) * 0x100000001b3n);
  }
  const suffix = hash.toString(16).padStart(16, '0');
  const slug = listingId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_CONNECTION_ID_LENGTH - suffix.length - 1)
    .replace(/-+$/, '');
  return `${slug || FALLBACK_CONNECTION_ID}-${suffix}`;
}
