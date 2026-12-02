import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { recordValue } from './i18n-check-catalogs.js';
import type { TranslationCheckPorts } from './i18n-check.js';

/** Native loading supports strip-safe TypeScript on Node >=22.18. Hosts with aliases inject a loader. */
async function loadModule({ root, file, loader }: { root: string; file: string; loader?: string }): Promise<Record<string, unknown>> {
  const absolute = resolve(root, file);
  if (loader === undefined) return import(pathToFileURL(absolute).href) as Promise<Record<string, unknown>>;
  const adapter = recordValue({ value: await import(pathToFileURL(resolve(root, loader)).href) });
  if (!adapter || typeof adapter.loadCatalogModule !== 'function') throw new Error('loader-export-required: loadCatalogModule');
  const result: unknown = await adapter.loadCatalogModule({ file: absolute });
  const module = recordValue({ value: result });
  if (!module) throw new Error('invalid-loader-result');
  return module;
}

/** Node built-ins only. The pure checker and test helper never import this adapter. */
export function createNodeTranslationCheckPorts({ write }: { write: (required: { text: string }) => void }): TranslationCheckPorts {
  return {
    findFiles: async ({ root, patterns }) => globSync([...patterns], {
      cwd: root,
      exclude: ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/coverage/**', '**/__tests__/**'],
    }).map((file) => file.replace(/\\/g, '/')),
    loadModule,
    readJson: async ({ root, file }) => JSON.parse(readFileSync(resolve(root, file), 'utf8')) as unknown,
    write,
  };
}
