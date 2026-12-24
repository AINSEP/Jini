/**
 * @file The one error ID format every incident uses: `ERR-XXXX-XXXX-XXXX-XXXX`.
 *
 * Why one format, and why this one: `formatUserFacingError` recovers exactly this shape from a
 * cause's plain text. A chat consumer that rebuilds `new Error(message)` and an Electron renderer
 * that only receives a rejection's message both lose every typed field, so the ID has to survive as
 * words. Hosts pass this function's result through their `ids` port; the daemon's tool-failure
 * decorator mints its IDs the same way, so a tool failure and a route incident look alike.
 */

/** Means "no ID". Stands in when the host's ID port itself fails, so the record and the caller still agree on one value.
 * It is the last stand-in: the runtime's random source is asked first. */
export const UNAVAILABLE_ERROR_ID = 'ERR-0000-0000-0000-0000';

/**
 * Mints one error ID: 64 bits from the host's random source (`crypto.randomBytes` in a Node host),
 * formatted `ERR-XXXX-XXXX-XXXX-XXXX` in upper-case hex. Randomness is a port, so this stays pure.
 * An all-digit draw gets one hex letter so credit-card redaction leaves the ID readable.
 *
 * @param required.randomHex - Returns `bytes` random bytes as hex (16 characters for the 8 asked for).
 * @returns The ID. It has the four-group shape whenever the source returns the 16 characters asked for.
 * @complexity O(1).
 */
export function mintToolErrorId(required: { randomHex: (required: { bytes: number }) => string }, _optional: Record<string, never> = {}): string {
  let hex = required.randomHex({ bytes: 8 }).toUpperCase();
  if (/^[0-9]{16}$/.test(hex)) {
    // Four decimal digits give 10,000 equally likely values, divisible by the 16 positions.
    const position = Number(hex.slice(0, 4)) % hex.length;
    const letter = 'ABCDEF'.charAt(Number(hex.charAt(position)) % 6);
    hex = hex.slice(0, position) + letter + hex.slice(position + 1);
  }
  const groups = hex.match(/.{4}/g) ?? [];
  return `ERR-${groups.join('-')}`;
}
