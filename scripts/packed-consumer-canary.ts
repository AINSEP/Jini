/** Portable downstream proof: run with `node --import tsx scripts/packed-consumer-canary.ts`. */
import { fileURLToPath } from 'node:url';
import { isMainModule } from './lib/is-main-module.js';
import { runPackedConsumerCanary } from './lib/packed-consumer.js';

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  try {
    console.log(JSON.stringify(runPackedConsumerCanary({ repoRoot: fileURLToPath(new URL('../', import.meta.url)) })));
  } catch (error: unknown) {
    console.error(error);
    process.exitCode = 1;
  }
}
