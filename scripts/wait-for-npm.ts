import { readFileSync } from 'node:fs';
import { isMainModule } from './lib/is-main-module.js';

const timeout = 15 * 60_000;

/** A successful upload can precede public visibility by minutes. Each request shares
 * the release deadline so even a stalled registry cannot add another polling round. */
async function visible(path: string, remaining: number): Promise<boolean> {
  try {
    const response = await fetch(`https://registry.npmjs.org/${path}`, {
      signal: AbortSignal.timeout(Math.min(10_000, remaining)),
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    // A transient network failure leaves this exact version in the next round.
    return false;
  }
}

/** Poll only successful uploads, dropping each version once it is installable.
 * @throws Names every version still absent after the shared 15-minute deadline.
 * @complexity O(uploads × polling rounds), with concurrent requests per round. */
export async function waitForNpm(paths: readonly string[]): Promise<void> {
  const missing = new Set(paths);
  const deadline = Date.now() + timeout;
  while (missing.size && Date.now() < deadline) {
    const remaining = deadline - Date.now();
    await Promise.all([...missing].map(async path => {
      if (await visible(path, remaining)) missing.delete(path);
    }));
    if (!missing.size) return;
    await new Promise(resolve => setTimeout(resolve, Math.min(15_000, deadline - Date.now())));
  }
  if (missing.size) throw new Error(`npm propagation timed out after 15 minutes. Missing: ${[...missing].join(', ')}`);
}

if (isMainModule({ moduleUrl: import.meta.url, entryPath: process.argv[1] })) {
  await waitForNpm(readFileSync(process.argv[2]!, 'utf8').split('\n').filter(Boolean));
}
