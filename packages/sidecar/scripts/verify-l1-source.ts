#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { runL1SourceProof } from "./l1-source-proof.ts";

const [evidenceRoot, ...extra] = process.argv.slice(2);
if (!evidenceRoot || extra.length > 0) {
  console.error("Usage: node packages/sidecar/scripts/verify-l1-source.ts <new-evidence-directory>");
  process.exitCode = 1;
} else {
  try {
    const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
    console.log(JSON.stringify(runL1SourceProof({ repoRoot, evidenceRoot }), null, 2));
  } catch (error) {
    // Raw subprocess logs belong in the evidence directory, not the summary channel.
    const message = error instanceof Error ? error.message.split("\n")[0] : undefined;
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    const detail = typeof code === "string" && /^[A-Z_]{1,48}$/.test(code) ? code : "no system code";
    console.error(message?.startsWith("L1 source:") ? message :
      `L1 source: could not copy inputs or resolve installed tools (${detail}); check installed dependencies and directory access.`);
    process.exitCode = 1;
  }
}
