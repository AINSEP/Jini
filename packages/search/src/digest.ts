/**
 * @file SHA-256 (FIPS 180-4) over a string's UTF-8 bytes, synchronous and dependency-free, so the
 * universal entry point needs neither `node:crypto` nor the async WebCrypto API. Used for index
 * names, where a collision-resistant digest of the full identity is required (not for secrets).
 * The shared implementation now lives in core's universal primitives.
 */
export { sha256Hex } from '@jini-ai/core/primitives';
