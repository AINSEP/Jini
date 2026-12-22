/**
 * @file When `putIfAbsent` may replace what already occupies a key: an incomplete file, left by a
 * write that failed before writes were atomic, would otherwise make that blob broken for good.
 */
import type { PutBlobInput } from "./ports.js";

/**
 * True when the stored size differs from the offered bytes AND those bytes really hash to the
 * claimed sha256, so an unverified caller can never replace a good file. Damage that keeps the
 * size is not detected: that would mean reading the stored file on every occupied key.
 * @complexity O(1) when the sizes match, otherwise O(bytes).
 */
export async function replacesDamagedBlob({ input, storedSize }: { input: PutBlobInput; storedSize: number | null }): Promise<boolean> {
  if (storedSize === null || storedSize === input.bytes.byteLength) return false;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(input.bytes));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") === input.sha256;
}
