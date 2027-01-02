/** Packages whose packed archive must also work, not only import, for a consumer that installs nothing else. */
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeOpenAI } from '../fixtures/fake-openai.js';
import { isolatedPnpmArgs, PackedInstallFailure } from './packed-install-diagnostics.js';

type Use = (
  input: { consumer: string; dependencies: Readonly<Record<string, string>> },
  ports: { runNode: (args: string[]) => Promise<string> },
) => Promise<void>;

/** Start the installed program and finish one turn against a scripted local provider. */
const useOpenCode: Use = async ({ consumer, dependencies }, { runNode }) => {
  copyFileSync(fileURLToPath(new URL('./packed-opencode-use.mjs', import.meta.url)), join(consumer, 'use.mjs'));
  const provider = await fakeOpenAI(() => ({ text: 'packed reply' }), () => {});
  try {
    const seen = JSON.parse(await runNode(['use.mjs', provider.baseUrl, 'fake-key-for-packed-use'])) as Record<string, string>;
    const expected = { version: dependencies['opencode-ai'], reason: 'done', text: 'packed reply' };
    const wrong = Object.entries(expected).filter(([name, value]) => seen[name] !== value).map(([name]) => name);
    if (wrong.length) throw new PackedInstallFailure({ code: 'PACKED_USE_MISMATCH', detail: wrong.join(', ') });
  } finally { await provider.close(); }
};

export const packedUses: ReadonlyMap<string, Use> = new Map([['@jini-ai/agent-harness', useOpenCode]]);

/** pnpm skips dependency install scripts by default, so no flag turns them off here. */
export function pnpmInstallArgs({ archive, scratch, user, global }: { archive: string; scratch: string; user: string; global: string }): string[] {
  return ['add', '--ignore-workspace', ...isolatedPnpmArgs({ user, global }),
    `--store-dir=${join(scratch, 'pnpm-store')}`, `--cache-dir=${join(scratch, 'pnpm-cache')}`, archive];
}
