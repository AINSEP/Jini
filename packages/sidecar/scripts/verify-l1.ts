#!/usr/bin/env node
import { formatL1Failure, verifyL1Artifacts } from "./l1-proof.ts";

// Keep the consumer location explicit: a missing argument must not silently prove this checkout.
const [consumerRoot, ...extra] = process.argv.slice(2);
if (!consumerRoot || extra.length > 0) {
  console.error("Usage: node packages/sidecar/scripts/verify-l1.ts <unpacked-consumer-root>");
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(await verifyL1Artifacts({ consumerRoot }), null, 2));
  } catch (error) {
    // Dependency import errors can include local paths; keep machine logs bounded and redacted.
    console.error(formatL1Failure({ error }));
    process.exitCode = 1;
  }
}
