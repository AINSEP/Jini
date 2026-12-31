import { createHash } from "node:crypto";

export function sha256Hex({ bytes }: { bytes: Uint8Array | string }, _optional = {}): string {
  return createHash("sha256").update(bytes).digest("hex");
}
