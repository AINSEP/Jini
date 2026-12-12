import { createHash } from "node:crypto";

/** Package creation and ordered loading must use the same wire encoding. */
export const hash = (bytes: Buffer) => `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
