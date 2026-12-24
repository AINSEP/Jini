import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** A tool that can stop to ask a person shows its title and summary as the heading of that question. */
describe('core tool metadata approval wording', () => {
  const dir = fileURLToPath(new URL('..', import.meta.url));
  const modules = readdirSync(dir).filter(name => name.endsWith('.ts'));

  it.each(modules)('%s names and explains every tool that can ask first', async (name) => {
    type Metadata = Record<string, { title?: string; summary?: string; approval?: { confirmation: string } }>;
    const mod = await import(`../${name}`) as Record<string, unknown>;
    const factory = Object.entries(mod).find(([key, value]) => key.startsWith('create') && typeof value === 'function')?.[1] as ((required: Record<string, string>) => Metadata) | undefined;
    const toolMetadata = (mod.toolMetadata as Metadata | undefined) ?? factory!({ siteKeyEnvName: 'SITE_KEY', archiveLabel: 'site ZIP', productName: 'Sample Host' });
    const unworded = Object.entries(toolMetadata)
      .filter(([, entry]) => entry.approval !== undefined && entry.approval.confirmation !== 'direct')
      .filter(([, entry]) => !entry.title?.trim() || !entry.summary?.trim().endsWith('.'))
      .map(([id]) => id);
    expect(unworded).toEqual([]);
  });
});
