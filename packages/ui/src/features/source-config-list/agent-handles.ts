/** Field keys use their own namespace and camel-case normalization to avoid action collisions. */
import { trimChars } from '../../utils/trim-chars.js';

const HANDLE_SEPARATOR = '-';
const FIELD_NAMESPACE = 'field';
const UNNAMEABLE_FIELD_SEGMENT = 'unnamed';

/**
 * Reduces one segment to the `[a-z0-9]+(-[a-z0-9]+)*` alphabet handles are restricted to.
 *
 * `SourceFieldSpec.key` is host data, not a handle: nothing stops a host keying a field
 * `oauthClientId`, `api_key`, or `Base URL`. `agentHandle()` THROWS on anything outside the
 * pattern, and a throw here would take down the whole settings surface for a field spec that is
 * otherwise perfectly valid — so keys are sanitized rather than validated, the same call this
 * package's `McpUiSurfaceCard` already makes for producer-supplied `ui://` URIs. The base handle
 * is NOT sanitized: it is the host's own explicit choice of name, and a bad one should fail loudly
 * at the first render rather than silently answer to a handle the host never wrote.
 *
 * @param segment - Arbitrary host text.
 * @returns The sanitized segment, or `''` when nothing survives.
 * @complexity O(n) in `segment.length`.
 */
function sanitizeHandleSegment(segment: string): string {
  const separated = segment
    .replace(/([a-z0-9])([A-Z])/g, (_match, first, second) => `${first}${HANDLE_SEPARATOR}${second}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, HANDLE_SEPARATOR);
  return trimChars({ value: separated, chars: '-' });
}

/**
 * The handle for one host-described field rendered under `base`.
 *
 * @param base - The component's own handle, as published by the host.
 * @param fieldKey - The `SourceFieldSpec.key` this field renders. Host data, so it is sanitized.
 * @returns `<base>-field-<kebab-cased key>`.
 * @complexity O(n) in `fieldKey.length`.
 */
export function sourceConfigFieldHandle({ base, fieldKey }: { base: string; fieldKey: string }, _optional: Record<string, never> = {}): string {
  const segment = sanitizeHandleSegment(fieldKey);
  return [base, FIELD_NAMESPACE, segment === '' ? UNNAMEABLE_FIELD_SEGMENT : segment].join(
    HANDLE_SEPARATOR,
  );
}
