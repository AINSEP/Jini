import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

// Keep the comparison synchronous in universal route handlers so another save cannot run before the write.
export function themeFileHash({ content }: { content: string }): string {
  return bytesToHex(sha256(new TextEncoder().encode(content)));
}
