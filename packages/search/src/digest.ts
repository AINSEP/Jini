/**
 * @file SHA-256 over a string's UTF-8 bytes, synchronous so the universal entry point needs neither
 * `node:crypto` nor the async WebCrypto API. Used for index names, where a collision-resistant
 * digest of the full identity is required (not for secrets).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/**
 * Lower-case hex SHA-256 of `required.text`'s UTF-8 encoding.
 * @complexity O(text length).
 */
export function sha256Hex(required: { readonly text: string }, _optional: Record<string, never> = {}): string {
  return bytesToHex(sha256(utf8ToBytes(required.text)));
}
